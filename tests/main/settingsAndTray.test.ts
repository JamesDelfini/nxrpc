import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../../src/main/appRuntime';
import type { DiscordActivityInput, DiscordTransport } from '../../src/main/discordTransport';
import type {
  ElectronHost,
  HostImage,
  HostOAuthWindow,
  HostTray,
  HostWindow,
  HostWindowOptions,
  OAuthWindowOptions,
  Rectangle,
  TrayMenuItem,
} from '../../src/main/electronHost';
import { IPC_CHANNELS } from '../../src/shared/ipc';
import type { AppShellState } from '../../src/shared/types';

function createRuntimeHarness(options: { dataDir?: string; fetchImpl?: typeof globalThis.fetch } = {}) {
  const dataDir = options.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'nxrpc-ticket06-'));
  const dockCalls: boolean[] = [];
  const loginItemCalls: boolean[] = [];
  let quitCount = 0;
  let connected = true;
  const discordEvents: Array<{ type: 'set'; activity: DiscordActivityInput } | { type: 'clear' }> = [];
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const poppedMenus: TrayMenuItem[][] = [];
  let rightClickListener: (() => void) | null = null;
  let fullWindowVisible = false;

  const makeWindow = (winOpts: HostWindowOptions): HostWindow => {
    let visible = winOpts.show;
    let destroyed = false;
    let bounds: Rectangle = { x: 0, y: 0, width: winOpts.width, height: winOpts.height };
    const closeListeners: Array<(event: { preventDefault: () => void }) => void> = [];
    return {
      loadView: async () => {},
      show: () => {
        visible = true;
        if (winOpts.kind === 'full') fullWindowVisible = true;
      },
      hide: () => {
        visible = false;
        if (winOpts.kind === 'full') fullWindowVisible = false;
      },
      focus: () => {},
      close: () => {
        let prevented = false;
        for (const fn of closeListeners) fn({ preventDefault: () => (prevented = true) });
        if (!prevented) {
          destroyed = true;
          visible = false;
          if (winOpts.kind === 'full') fullWindowVisible = false;
        }
      },
      destroy: () => {
        destroyed = true;
        visible = false;
        if (winOpts.kind === 'full') fullWindowVisible = false;
      },
      isVisible: () => visible,
      isDestroyed: () => destroyed,
      setBounds: (next) => {
        bounds = { ...bounds, ...next };
      },
      getBounds: () => bounds,
      send: () => {},
      onClose: (fn) => closeListeners.push(fn),
      onClosed: () => {},
      onBlur: () => {},
    };
  };

  const host: ElectronHost = {
    requestSingleInstanceLock: () => true,
    onSecondInstance: () => {},
    onBeforeQuit: () => {},
    onWindowAllClosed: () => {},
    quit: () => {
      quitCount += 1;
    },
    setDockVisible: (visible) => {
      dockCalls.push(visible);
    },
    setLaunchAtLogin: (enabled: boolean) => {
      loginItemCalls.push(enabled);
    },
    createWindow: makeWindow,
    createOAuthWindow: (_opts: OAuthWindowOptions): HostOAuthWindow => ({
      loadURL: async () => {},
      focus: () => {},
      close: () => {},
      destroy: () => {},
      isDestroyed: () => false,
      onWillRedirect: () => {},
      onWillNavigate: () => {},
      onClosed: () => {},
    }),
    createTemplateImage: (): HostImage => ({
      setTemplateImage: () => {},
      isTemplateImage: () => true,
    }),
    createTray: (): HostTray => ({
      onClick: () => {},
      onRightClick: (listener) => {
        rightClickListener = listener;
      },
      getBounds: () => ({ x: 1000, y: 0, width: 24, height: 22 }),
      popUpContextMenu: (items) => {
        poppedMenus.push(items);
      },
      setToolTip: () => {},
      destroy: () => {},
    }),
    getWorkAreaForPoint: () => ({ x: 0, y: 25, width: 1440, height: 875 }),
    handleIpc: (channel, handler) => {
      ipcHandlers.set(channel, handler);
    },
    removeIpcHandler: (channel) => {
      ipcHandlers.delete(channel);
    },
    getUserDataPath: () => dataDir,
    openExternal: async () => {},
    clearPartitionStorage: async () => {},
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (plainText) =>
        Buffer.from(`enc-v1:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8'),
      decryptStringAsync: async (encrypted) => ({
        result: Buffer.from(encrypted.toString('utf8').slice('enc-v1:'.length), 'base64').toString('utf8'),
        shouldReEncrypt: false,
      }),
    },
    now: () => Date.now(),
  };

  const discordTransport: DiscordTransport = {
    isConnected: () => connected,
    connect: async () => {
      connected = true;
    },
    disconnect: async () => {
      connected = false;
    },
    setActivity: async (activity) => {
      discordEvents.push({ type: 'set', activity });
    },
    clearActivity: async () => {
      discordEvents.push({ type: 'clear' });
    },
    onDisconnected: () => () => {},
  };

  const invoke = async <T = AppShellState>(channel: string, ...args: unknown[]): Promise<T> => {
    const handler = ipcHandlers.get(channel);
    if (!handler) throw new Error(`Missing IPC handler: ${channel}`);
    return (await handler({}, ...args)) as T;
  };

  return {
    dataDir,
    host,
    discordTransport,
    dockCalls,
    loginItemCalls,
    discordEvents,
    poppedMenus,
    getQuitCount: () => quitCount,
    isFullWindowVisible: () => fullWindowVisible,
    triggerTrayRightClick: () => rightClickListener?.(),
    invoke,
  };
}

const tempDirs: string[] = [];
const activeRuntimes: AppRuntime[] = [];

afterEach(() => {
  for (const rt of activeRuntimes.splice(0)) {
    rt.quit();
  }
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Ticket 06: macOS Settings persistence, Dock/Login reconciliation & tray context menu', () => {
  it('persists Show in Dock and activity display settings and reconciles Dock visibility on startup', async () => {
    const h1 = createRuntimeHarness();
    tempDirs.push(h1.dataDir);

    const rt1 = (await createAppRuntime(h1.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h1.discordTransport,
    }))!;

    expect(rt1.getState().settings.showInDock).toBe(false);
    expect(h1.dockCalls).toEqual([false]);

    const updated = await h1.invoke(IPC_CHANNELS.UPDATE_SETTINGS, {
      showInDock: true,
      showSysDescription: false,
      showConsoleBadge: false,
    });
    expect(updated.settings.showInDock).toBe(true);
    expect(updated.settings.showSysDescription).toBe(false);
    expect(updated.settings.showConsoleBadge).toBe(false);
    expect(h1.dockCalls).toEqual([false, true]);
    rt1.quit();

    // Restart on same dataDir -> reconciles Show in Dock directly on boot without hiding first
    const h2 = createRuntimeHarness({ dataDir: h1.dataDir });
    const rt2 = (await createAppRuntime(h2.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h2.discordTransport,
    }))!;

    expect(rt2.getState().settings.showInDock).toBe(true);
    expect(rt2.getState().settings.showSysDescription).toBe(false);
    expect(rt2.getState().settings.showConsoleBadge).toBe(false);
    expect(h2.dockCalls).toEqual([true]);

    await h2.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { showInDock: false });
    expect(h2.dockCalls).toEqual([true, false]);
    rt2.quit();

    const h3 = createRuntimeHarness({ dataDir: h1.dataDir });
    const rt3 = (await createAppRuntime(h3.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h3.discordTransport,
    }))!;
    activeRuntimes.push(rt3);

    expect(rt3.getState().settings.showInDock).toBe(false);
    expect(h3.dockCalls).toEqual([false]);
  });

  it('persists Launch at Login and reconciles login item settings on startup and toggle', async () => {
    const h1 = createRuntimeHarness();
    tempDirs.push(h1.dataDir);

    const rt1 = (await createAppRuntime(h1.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h1.discordTransport,
    }))!;

    expect(rt1.getState().settings.launchAtLogin).toBe(false);
    expect(h1.loginItemCalls).toEqual([false]);

    const enabledState = await h1.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { launchAtLogin: true });
    expect(enabledState.settings.launchAtLogin).toBe(true);
    expect(h1.loginItemCalls).toEqual([false, true]);
    rt1.quit();

    // Restart reconciles launchAtLogin: true directly on boot
    const h2 = createRuntimeHarness({ dataDir: h1.dataDir });
    const rt2 = (await createAppRuntime(h2.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h2.discordTransport,
    }))!;

    expect(rt2.getState().settings.launchAtLogin).toBe(true);
    expect(h2.loginItemCalls).toEqual([true]);

    const disabledState = await h2.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { launchAtLogin: false });
    expect(disabledState.settings.launchAtLogin).toBe(false);
    expect(h2.loginItemCalls).toEqual([true, false]);
    rt2.quit();

    const h3 = createRuntimeHarness({ dataDir: h1.dataDir });
    const rt3 = (await createAppRuntime(h3.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h3.discordTransport,
    }))!;
    activeRuntimes.push(rt3);

    expect(rt3.getState().settings.launchAtLogin).toBe(false);
    expect(h3.loginItemCalls).toEqual([false]);
  });

  it('opens dynamic native tray context menu with Open Full Window, Pause / Resume RPC, Poll Now, and Quit', async () => {
    let currentGameName = 'Mario Kart World';
    let currentShopUri = 'https://ec.nintendo.com/title_detail/mkw';

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        return new Response(
          JSON.stringify({
            status: 0,
            result: {
              friends: [
                {
                  nsaId: 'nsa-target',
                  name: 'Main Switch',
                  imageUri: null,
                  presence: {
                    state: 'PLAYING',
                    updatedAt: 1_700_000_000,
                    logoutAt: 0,
                    platform: 'Switch 2',
                    game: {
                      name: currentGameName,
                      shopUri: currentShopUri,
                      sysDescription: 'Online',
                      totalPlayTime: 9000,
                      firstPlayedAt: 1_600_000_000,
                    },
                  },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const h = createRuntimeHarness({ fetchImpl: mockFetch });
    tempDirs.push(h.dataDir);
    const vaultPayload = {
      sessionToken: 'sess-t6',
      coralAccessToken: 'coral-t6',
      coralTokenExpiresAtMs: Date.now() + 7_200_000,
      activeFProvider: 'imink',
      watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherT6' },
      nsoVersion: '2.10.1',
    };
    const encoded = Buffer.from(JSON.stringify(vaultPayload), 'utf8').toString('base64');
    fs.writeFileSync(path.join(h.dataDir, 'auth-session.vault'), `enc-v1:${encoded}`, 'utf8');
    fs.writeFileSync(
      path.join(h.dataDir, 'settings.json'),
      JSON.stringify({ fProviderCustomUrl: null, targetNsaId: 'nsa-target' }, null, 2),
      'utf8',
    );

    const rt = (await createAppRuntime(h.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h.dataDir,
      fetch: mockFetch,
      discordTransport: h.discordTransport,
    }))!;
    activeRuntimes.push(rt);

    expect(rt.getState().preview.mode).toBe('live');
    expect(rt.getState().preview.gameName).toBe('Mario Kart World');

    // Right-click while live -> shows Pause RPC
    h.triggerTrayRightClick();
    expect(h.poppedMenus).toHaveLength(1);
    const menu1 = h.poppedMenus[0]!;
    expect(menu1.map((item) => ('label' in item ? item.label : '---'))).toEqual([
      'Open Full Window',
      'Pause RPC',
      'Poll Now',
      '---',
      'Quit',
    ]);

    const pauseItem = menu1[1]!;
    if ('click' in pauseItem) pauseItem.click();
    await vi.waitFor(() => {
      expect(rt.getState().settings.publishRpc).toBe(false);
    });
    expect(rt.getState().preview.mode).toBe('paused');
    expect(h.discordEvents.at(-1)).toEqual({ type: 'clear' });

    // Right-click while paused -> label switches dynamically to Resume RPC
    h.triggerTrayRightClick();
    expect(h.poppedMenus).toHaveLength(2);
    const menu2 = h.poppedMenus[1]!;
    expect(menu2.map((item) => ('label' in item ? item.label : '---'))).toEqual([
      'Open Full Window',
      'Resume RPC',
      'Poll Now',
      '---',
      'Quit',
    ]);

    const resumeItem = menu2[1]!;
    if ('click' in resumeItem) resumeItem.click();
    await vi.waitFor(() => {
      expect(rt.getState().settings.publishRpc).toBe(true);
    });
    expect(rt.getState().preview.mode).toBe('live');
    expect(h.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({ details: 'Mario Kart World' }),
    });

    // Click Poll Now from tray menu -> polls NSO and updates Discord activity
    currentGameName = 'Splatoon 3';
    currentShopUri = 'https://ec.nintendo.com/title_detail/splat3';
    const pollItem = menu2[2]!;
    if ('click' in pollItem) pollItem.click();
    await vi.waitFor(() => {
      expect(rt.getState().preview.gameName).toBe('Splatoon 3');
    });
    expect(h.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({ details: 'Splatoon 3' }),
    });

    // Click Open Full Window and Quit from tray menu
    const openItem = menu2[0]!;
    if ('click' in openItem) openItem.click();
    expect(h.isFullWindowVisible()).toBe(true);

    const quitItem = menu2[4]!;
    if ('click' in quitItem) quitItem.click();
    expect(h.getQuitCount()).toBe(1);
  });

  it('persists all 5 Full Window Settings together without clobbering across restart', async () => {
    const h1 = createRuntimeHarness();
    tempDirs.push(h1.dataDir);

    const rt1 = (await createAppRuntime(h1.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h1.discordTransport,
    }))!;

    await h1.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { showInDock: true, launchAtLogin: true });
    await h1.invoke(IPC_CHANNELS.SET_GRACE_PERIOD, 240);
    await h1.invoke(IPC_CHANNELS.SET_F_PROVIDER_URL, 'https://custom-znca.example/api/znca/f');
    await h1.invoke(IPC_CHANNELS.SET_DISCORD_CLIENT_ID, '555666777888999000');
    rt1.quit();

    const h2 = createRuntimeHarness({ dataDir: h1.dataDir });
    const rt2 = (await createAppRuntime(h2.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h2.discordTransport,
    }))!;
    activeRuntimes.push(rt2);

    const restored = rt2.getState();
    expect(restored.settings.showInDock).toBe(true);
    expect(restored.settings.launchAtLogin).toBe(true);
    expect(restored.gracePeriodSec).toBe(240);
    expect(restored.fProviderCustomUrl).toBe('https://custom-znca.example/api/znca/f');
    expect(restored.discordClientId).toBe('555666777888999000');
    expect(h2.dockCalls).toEqual([true]);
    expect(h2.loginItemCalls).toEqual([true]);
  });
});
