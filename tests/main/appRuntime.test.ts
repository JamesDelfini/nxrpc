import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAppRuntime } from '../../src/main/appRuntime';
import type {
  ElectronHost,
  HostImage,
  HostOAuthWindow,
  HostTray,
  HostWindow,
  HostWindowOptions,
  OAuthNavigationEvent,
  OAuthWindowOptions,
  Rectangle,
} from '../../src/main/electronHost';
import { IPC_CHANNELS } from '../../src/shared/ipc';
import type { AppShellState, PreviewMode } from '../../src/shared/types';

function createFakeHost(options: { singleInstanceLock?: boolean } = {}) {
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nxrpc-runtime-test-'));
  const dockCalls: boolean[] = [];
  let quitCount = 0;
  let secondInstanceListener: (() => void) | null = null;
  let beforeQuitListener: (() => void) | null = null;
  let windowAllClosedListener: (() => void) | null = null;
  const createdWindows: Array<{ options: HostWindowOptions; win: FakeWindow }> = [];
  const createdTrays: FakeTray[] = [];
  const createdImages: Array<{
    representations: Array<{ width: number; height: number; pngBuffer: Buffer; scaleFactor: number }>;
    isTemplate: boolean;
  }> = [];
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>();

  class FakeWindow implements HostWindow {
    visible: boolean;
    destroyed = false;
    focusedCount = 0;
    bounds: Rectangle;
    loadedViews: string[] = [];
    sentMessages: Array<{ channel: string; payload: unknown }> = [];
    private closeListeners: Array<(event: { preventDefault: () => void }) => void> = [];
    private closedListeners: Array<() => void> = [];
    private blurListeners: Array<() => void> = [];

    constructor(opts: HostWindowOptions) {
      this.visible = opts.show;
      this.bounds = { x: 0, y: 0, width: opts.width, height: opts.height };
    }

    async loadView(view: 'popover' | 'full') {
      this.loadedViews.push(view);
    }
    show() {
      this.visible = true;
    }
    hide() {
      this.visible = false;
    }
    focus() {
      this.focusedCount += 1;
    }
    close() {
      let prevented = false;
      for (const listener of this.closeListeners) {
        listener({
          preventDefault: () => {
            prevented = true;
          },
        });
      }
      if (!prevented) {
        this.destroyed = true;
        this.visible = false;
        for (const listener of this.closedListeners) {
          listener();
        }
      }
    }
    destroy() {
      this.destroyed = true;
      this.visible = false;
    }
    isVisible() {
      return this.visible;
    }
    isDestroyed() {
      return this.destroyed;
    }
    setBounds(next: Partial<Rectangle>) {
      this.bounds = { ...this.bounds, ...next };
    }
    getBounds() {
      return this.bounds;
    }
    send(channel: string, payload: unknown) {
      this.sentMessages.push({ channel, payload });
    }
    onClose(listener: (event: { preventDefault: () => void }) => void) {
      this.closeListeners.push(listener);
    }
    onClosed(listener: () => void) {
      this.closedListeners.push(listener);
    }
    onBlur(listener: () => void) {
      this.blurListeners.push(listener);
    }
    triggerBlur() {
      for (const listener of this.blurListeners) {
        listener();
      }
    }
  }

  class FakeTray implements HostTray {
    destroyed = false;
    tooltip: string;
    bounds: Rectangle = { x: 1120, y: 0, width: 28, height: 22 };
    private clickListeners: Array<() => void> = [];
    private rightClickListeners: Array<() => void> = [];
    poppedMenus: Array<Array<{ label: string; accelerator?: string; click: () => void } | { type: 'separator' }>> = [];

    constructor(public image: HostImage, tooltip: string) {
      this.tooltip = tooltip;
    }
    onClick(listener: () => void) {
      this.clickListeners.push(listener);
    }
    onRightClick(listener: () => void) {
      this.rightClickListeners.push(listener);
    }
    getBounds() {
      return this.bounds;
    }
    popUpContextMenu(items: Array<{ label: string; accelerator?: string; click: () => void } | { type: 'separator' }>) {
      this.poppedMenus.push(items);
    }
    setToolTip(tooltip: string) {
      this.tooltip = tooltip;
    }
    destroy() {
      this.destroyed = true;
    }
    triggerClick() {
      for (const listener of this.clickListeners) listener();
    }
    triggerRightClick() {
      for (const listener of this.rightClickListeners) listener();
    }
  }

  const host: ElectronHost = {
    requestSingleInstanceLock: () => options.singleInstanceLock ?? true,
    onSecondInstance: (listener) => {
      secondInstanceListener = listener;
    },
    onBeforeQuit: (listener) => {
      beforeQuitListener = listener;
    },
    onWindowAllClosed: (listener) => {
      windowAllClosedListener = listener;
    },
    quit: () => {
      quitCount += 1;
    },
    setDockVisible: (visible) => {
      dockCalls.push(visible);
    },
    setLaunchAtLogin: () => {},
    createWindow: (winOpts) => {
      const win = new FakeWindow(winOpts);
      createdWindows.push({ options: winOpts, win });
      return win;
    },
    createOAuthWindow: (_oauthOpts: OAuthWindowOptions): HostOAuthWindow => ({
      loadURL: async () => {},
      focus: () => {},
      close: () => {},
      destroy: () => {},
      isDestroyed: () => false,
      onWillRedirect: (_listener: (event: OAuthNavigationEvent) => void) => {},
      onWillNavigate: (_listener: (event: OAuthNavigationEvent) => void) => {},
      onClosed: () => {},
    }),
    createTemplateImage: (representations) => {
      const record = { representations, isTemplate: false };
      createdImages.push(record);
      return {
        setTemplateImage: (isTemplate) => {
          record.isTemplate = isTemplate;
        },
        isTemplateImage: () => record.isTemplate,
      };
    },
    createTray: (image, tooltip) => {
      const tray = new FakeTray(image, tooltip);
      createdTrays.push(tray);
      return tray;
    },
    getWorkAreaForPoint: () => ({ x: 0, y: 25, width: 1440, height: 875 }),
    handleIpc: (channel, handler) => {
      ipcHandlers.set(channel, handler);
    },
    removeIpcHandler: (channel) => {
      ipcHandlers.delete(channel);
    },
    getUserDataPath: () => tempDataDir,
    openExternal: async () => {},
    clearPartitionStorage: async () => {},
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (plainText) => Buffer.from(plainText, 'utf8'),
      decryptStringAsync: async (encrypted) => ({
        result: encrypted.toString('utf8'),
        shouldReEncrypt: false,
      }),
    },
    now: () => 1_700_000_000_000,
  };

  return {
    host,
    dockCalls,
    getQuitCount: () => quitCount,
    createdWindows,
    createdTrays,
    createdImages,
    ipcHandlers,
    triggerSecondInstance: () => secondInstanceListener?.(),
    triggerBeforeQuit: () => beforeQuitListener?.(),
    triggerWindowAllClosed: () => windowAllClosedListener?.(),
  };
}

describe('createAppRuntime', () => {
  it('quits immediately without creating tray or windows when single-instance lock fails', async () => {
    const fake = createFakeHost({ singleInstanceLock: false });

    const runtime = await createAppRuntime(fake.host, { preloadPath: '/app/preload.cjs' });

    expect(runtime).toBeNull();
    expect(fake.getQuitCount()).toBe(1);
    expect(fake.createdWindows).toHaveLength(0);
    expect(fake.createdTrays).toHaveLength(0);
  });

  it('hides Dock by default, keeps windows hidden on boot, and focuses Full Window on second-instance launch', async () => {
    const fake = createFakeHost({ singleInstanceLock: true });

    await createAppRuntime(fake.host, { preloadPath: '/app/preload.cjs' });

    expect(fake.dockCalls).toEqual([false]);
    expect(fake.createdTrays).toHaveLength(1);

    const fullEntry = fake.createdWindows.find((w) => w.options.kind === 'full');
    const popoverEntry = fake.createdWindows.find((w) => w.options.kind === 'popover');
    expect(fullEntry).toBeDefined();
    expect(popoverEntry).toBeDefined();
    expect(fullEntry!.win.isVisible()).toBe(false);
    expect(popoverEntry!.win.isVisible()).toBe(false);

    fake.triggerSecondInstance();

    expect(fullEntry!.win.isVisible()).toBe(true);
    expect(fullEntry!.win.focusedCount).toBe(1);
  });

  it('enforces sandbox, contextIsolation, and nodeIntegration:false on every BrowserWindow', async () => {
    const fake = createFakeHost();

    await createAppRuntime(fake.host, { preloadPath: '/app/preload.cjs' });

    expect(fake.createdWindows).toHaveLength(2);
    for (const { options } of fake.createdWindows) {
      expect(options.webPreferences).toEqual({
        preload: '/app/preload.cjs',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      });
    }
  });

  it('hides Full Window to tray on close without quitting, and cleans up on explicit quit', async () => {
    const fake = createFakeHost();
    const runtime = await createAppRuntime(fake.host, { preloadPath: '/app/preload.cjs' });
    const fullEntry = fake.createdWindows.find((w) => w.options.kind === 'full')!;

    runtime!.openFullWindow();
    expect(fullEntry.win.isVisible()).toBe(true);

    fullEntry.win.close();
    expect(fullEntry.win.isDestroyed()).toBe(false);
    expect(fullEntry.win.isVisible()).toBe(false);
    expect(fake.getQuitCount()).toBe(0);

    fake.triggerWindowAllClosed();
    expect(fake.getQuitCount()).toBe(0);

    runtime!.quit();
    expect(fake.createdTrays[0]!.destroyed).toBe(true);
    expect(fullEntry.win.isDestroyed()).toBe(true);
    expect(fake.getQuitCount()).toBe(1);
  });

  it('registers a monochrome PNG template tray icon and toggles anchored popover + context menu', async () => {
    const fake = createFakeHost();
    await createAppRuntime(fake.host, { preloadPath: '/app/preload.cjs' });

    expect(fake.createdImages).toHaveLength(1);
    const img = fake.createdImages[0]!;
    expect(img.isTemplate).toBe(true);
    expect(img.representations.map((r) => [r.width, r.height, r.scaleFactor])).toEqual([
      [18, 18, 1],
      [36, 36, 2],
    ]);
    for (const rep of img.representations) {
      expect(rep.pngBuffer.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }

    const tray = fake.createdTrays[0]!;
    const popoverEntry = fake.createdWindows.find((w) => w.options.kind === 'popover')!;
    const fullEntry = fake.createdWindows.find((w) => w.options.kind === 'full')!;

    tray.triggerClick();
    expect(popoverEntry.win.isVisible()).toBe(true);
    expect(popoverEntry.win.focusedCount).toBe(1);
    const bounds = popoverEntry.win.getBounds();
    // Tray center x = 1120 + 28/2 = 1134; popover width 344 -> x = 1134 - 172 = 962, clamped in [8..1432-344]
    expect(bounds.x).toBe(962);
    expect(bounds.y).toBe(26);

    tray.triggerClick();
    expect(popoverEntry.win.isVisible()).toBe(false);

    tray.triggerClick();
    expect(popoverEntry.win.isVisible()).toBe(true);
    popoverEntry.win.triggerBlur();
    expect(popoverEntry.win.isVisible()).toBe(false);

    tray.triggerRightClick();
    expect(tray.poppedMenus).toHaveLength(1);
    const menuLabels = tray.poppedMenus[0]!.map((item) => ('label' in item ? item.label : '---'));
    expect(menuLabels).toEqual(['Open Full Window', 'Pause RPC', 'Poll Now', '---', 'Quit']);
    const openItem = tray.poppedMenus[0]![0]!;
    if ('click' in openItem) openItem.click();
    expect(fullEntry.win.isVisible()).toBe(true);
  });

  it('registers IPC handlers, updates Dock/RPC settings, switches PreviewMode stubs, and strips totalPlayTime and firstPlayedAt', async () => {
    const fake = createFakeHost();
    await createAppRuntime(fake.host, {
      preloadPath: '/app/preload.cjs',
      initialPresence: {
        mode: 'live',
        targetName: 'Main Switch',
        platform: 'Switch 2',
        gameName: 'Mario Kart World',
        sysDescription: 'Online Knockout Tour · 24 Players',
        imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        startedAtEpochMs: 1_699_995_000_000,
        graceRemainingSec: null,
        syncedSecondsAgo: 12,
        totalPlayTime: 4800,
        firstPlayedAt: 1_600_000_000,
      } as Record<string, unknown>,
    });

    const getState = fake.ipcHandlers.get(IPC_CHANNELS.GET_SHELL_STATE)!;
    const updateSettings = fake.ipcHandlers.get(IPC_CHANNELS.UPDATE_SETTINGS)!;
    const pollNow = fake.ipcHandlers.get(IPC_CHANNELS.POLL_NOW)!;
    const setStubMode = fake.ipcHandlers.get(IPC_CHANNELS.SET_PREVIEW_STUB_MODE)!;
    const openFull = fake.ipcHandlers.get(IPC_CHANNELS.OPEN_FULL_WINDOW)!;
    const hidePopover = fake.ipcHandlers.get(IPC_CHANNELS.HIDE_POPOVER)!;
    const quitApp = fake.ipcHandlers.get(IPC_CHANNELS.QUIT_APP)!;

    const initial = (await getState({})) as AppShellState;
    expect(initial.preview.mode).toBe('live');
    expect(initial.preview.gameName).toBe('Mario Kart World');
    expect(initial.preview.outgoingDiscordPayload).toEqual({
      details: 'Mario Kart World',
      state: 'Online Knockout Tour · 24 Players',
      large_image: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
      large_text: 'Mario Kart World',
      small_image: 'badge_switch_2',
      small_text: 'Nintendo Switch 2',
      timestamps: { start: 1_699_995_000 },
      status_display_type: 'Details',
    });
    expect(JSON.stringify(initial)).not.toContain('totalPlayTime');
    expect(JSON.stringify(initial)).not.toContain('firstPlayedAt');

    const paused = (await updateSettings({}, { publishRpc: false, showInDock: true })) as AppShellState;
    expect(paused.preview.mode).toBe('paused');
    expect(paused.preview.outgoingDiscordPayload).toBeNull();
    expect(fake.dockCalls).toEqual([false, true]);

    const fullEntry = fake.createdWindows.find((w) => w.options.kind === 'full')!;
    expect(fullEntry.win.sentMessages.at(-1)).toEqual({
      channel: IPC_CHANNELS.SHELL_STATE_CHANGED,
      payload: paused,
    });

    const resumed = (await updateSettings({}, { publishRpc: true, showSysDescription: false, showConsoleBadge: false })) as AppShellState;
    expect(resumed.preview.mode).toBe('live');
    expect(resumed.preview.outgoingDiscordPayload).toEqual({
      details: 'Mario Kart World',
      large_image: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
      large_text: 'Mario Kart World',
      timestamps: { start: 1_699_995_000 },
      status_display_type: 'Details',
    });

    const polled = (await pollNow({})) as AppShellState;
    expect(polled.preview.syncedSecondsAgo).toBe(0);

    for (const mode of ['grace', 'discord_offline', 'idle', 'paused', 'live'] satisfies PreviewMode[]) {
      const next = (await setStubMode({}, mode)) as AppShellState;
      expect(next.preview.mode).toBe(mode);
      expect(JSON.stringify(next)).not.toContain('totalPlayTime');
      expect(JSON.stringify(next)).not.toContain('firstPlayedAt');
    }

    fake.createdTrays[0]!.triggerClick();
    const popoverEntry = fake.createdWindows.find((w) => w.options.kind === 'popover')!;
    expect(popoverEntry.win.isVisible()).toBe(true);
    await hidePopover({});
    expect(popoverEntry.win.isVisible()).toBe(false);

    await openFull({});
    expect(fullEntry.win.isVisible()).toBe(true);

    await quitApp({});
    expect(fake.getQuitCount()).toBe(1);
  });
});
