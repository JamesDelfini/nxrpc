import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import type { DiscordActivityInput, DiscordTransport } from '../../../src/main/discordTransport';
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
  TemplateImageRepresentation,
  TrayMenuItem,
} from '../../../src/main/electronHost';
import type { AppShellState, AppWindowKind } from '../../../src/shared/types';

export interface FakeOAuthWindowRecord {
  options: OAuthWindowOptions;
  loadedUrls: string[];
  destroyed: boolean;
  closed: boolean;
  focusCount: number;
  emitRedirect: (url: string) => { prevented: boolean };
  emitNavigate: (url: string) => { prevented: boolean };
  emitUserClose: () => void;
}

export interface FakeHostWindow extends HostWindow {
  focusedCount: number;
  loadedViews: AppWindowKind[];
  sentMessages: Array<{ channel: string; payload: unknown }>;
  triggerBlur: () => void;
}

export interface FakeHostTray extends HostTray {
  destroyed: boolean;
  poppedMenus: TrayMenuItem[][];
  triggerClick: () => void;
  triggerRightClick: () => void;
}

export interface RuntimeHarnessOptions {
  dataDir?: string;
  singleInstanceLock?: boolean;
  encryptionAvailable?: boolean;
  shouldReEncrypt?: boolean;
  decryptError?: Error | null;
  discordConnected?: boolean;
  supportsDiscordConnect?: boolean;
  discordOnline?: boolean;
  failNextConnect?: boolean;
  now?: () => number;
  fetchImpl?: typeof globalThis.fetch;
}

/** Creates an isolated external-boundary test harness (`ElectronHost` + `DiscordTransport` + `fetch`). */
export function createRuntimeTestHarness(options: RuntimeHarnessOptions = {}) {
  const dataDir = options.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'nxrpc-test-'));
  let encryptionAvailable = options.encryptionAvailable ?? true;
  let shouldReEncrypt = options.shouldReEncrypt ?? false;
  let decryptError = options.decryptError ?? null;
  let discordOnline = options.discordOnline ?? true;
  let discordConnected = options.discordConnected ?? false;
  let connectedClientId: string | null = null;
  let failNextConnect = options.failNextConnect ?? false;
  let quitCount = 0;

  let secondInstanceListener: (() => void) | null = null;
  let beforeQuitListener: (() => void) | null = null;
  let windowAllClosedListener: (() => void) | null = null;

  const dockCalls: boolean[] = [];
  const loginItemCalls: boolean[] = [];
  const openedExternalUrls: string[] = [];
  const clearedPartitions: string[] = [];
  const encryptCalls: string[] = [];
  const decryptCalls: Buffer[] = [];
  const connectCalls: string[] = [];
  const disconnectCalls: number[] = [];
  const discordEvents: Array<{ type: 'set'; activity: DiscordActivityInput } | { type: 'clear' }> = [];
  const disconnectListeners = new Set<() => void>();

  const createdWindows: Array<{ options: HostWindowOptions; win: FakeHostWindow }> = [];
  const createdTrays: FakeHostTray[] = [];
  const createdImages: Array<{ representations: TemplateImageRepresentation[]; isTemplate: boolean }> = [];
  const sentMessages: Array<{ kind: AppWindowKind; channel: string; payload: AppShellState }> = [];
  const oauthWindows: FakeOAuthWindowRecord[] = [];
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>();

  const createWindow = (winOpts: HostWindowOptions): FakeHostWindow => {
    let visible = winOpts.show;
    let destroyed = false;
    let bounds: Rectangle = { x: 0, y: 0, width: winOpts.width, height: winOpts.height };
    const closeListeners: Array<(event: { preventDefault: () => void }) => void> = [];
    const closedListeners: Array<() => void> = [];
    const blurListeners: Array<() => void> = [];

    const win: FakeHostWindow = {
      focusedCount: 0,
      loadedViews: [],
      sentMessages: [],
      loadView: async (view) => {
        win.loadedViews.push(view);
      },
      show: () => {
        visible = true;
      },
      hide: () => {
        visible = false;
      },
      focus: () => {
        win.focusedCount += 1;
      },
      close: () => {
        let prevented = false;
        for (const fn of closeListeners) {
          fn({ preventDefault: () => (prevented = true) });
        }
        if (!prevented) {
          destroyed = true;
          visible = false;
          for (const fn of closedListeners) fn();
        }
      },
      destroy: () => {
        destroyed = true;
        visible = false;
      },
      isVisible: () => visible,
      isDestroyed: () => destroyed,
      setBounds: (next) => {
        bounds = { ...bounds, ...next };
      },
      getBounds: () => bounds,
      send: (channel, payload) => {
        win.sentMessages.push({ channel, payload });
        sentMessages.push({
          kind: winOpts.kind,
          channel,
          payload: payload as AppShellState,
        });
      },
      onClose: (fn) => closeListeners.push(fn),
      onClosed: (fn) => closedListeners.push(fn),
      onBlur: (fn) => blurListeners.push(fn),
      triggerBlur: () => {
        for (const fn of blurListeners) fn();
      },
    };

    createdWindows.push({ options: winOpts, win });
    return win;
  };

  const host: ElectronHost = {
    requestSingleInstanceLock: () => options.singleInstanceLock ?? true,
    onSecondInstance: (fn) => {
      secondInstanceListener = fn;
    },
    onBeforeQuit: (fn) => {
      beforeQuitListener = fn;
    },
    onWindowAllClosed: (fn) => {
      windowAllClosedListener = fn;
    },
    quit: () => {
      quitCount += 1;
    },
    setDockVisible: (visible) => {
      dockCalls.push(visible);
    },
    setLaunchAtLogin: (enabled) => {
      loginItemCalls.push(enabled);
    },
    createWindow,
    createOAuthWindow: (winOpts): HostOAuthWindow => {
      const redirectListeners: Array<(event: OAuthNavigationEvent) => void> = [];
      const navigateListeners: Array<(event: OAuthNavigationEvent) => void> = [];
      const closedListeners: Array<() => void> = [];
      const record: FakeOAuthWindowRecord = {
        options: winOpts,
        loadedUrls: [],
        destroyed: false,
        closed: false,
        focusCount: 0,
        emitRedirect: (url) => {
          let prevented = false;
          for (const fn of redirectListeners) fn({ url, preventDefault: () => (prevented = true) });
          return { prevented };
        },
        emitNavigate: (url) => {
          let prevented = false;
          for (const fn of navigateListeners) fn({ url, preventDefault: () => (prevented = true) });
          return { prevented };
        },
        emitUserClose: () => {
          record.closed = true;
          record.destroyed = true;
          for (const fn of closedListeners) fn();
        },
      };
      oauthWindows.push(record);
      return {
        loadURL: async (url) => {
          record.loadedUrls.push(url);
        },
        focus: () => {
          record.focusCount += 1;
        },
        close: () => {
          record.closed = true;
          record.destroyed = true;
          for (const fn of closedListeners) fn();
        },
        destroy: () => {
          record.destroyed = true;
        },
        isDestroyed: () => record.destroyed,
        onWillRedirect: (fn) => redirectListeners.push(fn),
        onWillNavigate: (fn) => navigateListeners.push(fn),
        onClosed: (fn) => closedListeners.push(fn),
      };
    },
    createTemplateImage: (representations): HostImage => {
      const record = { representations, isTemplate: false };
      createdImages.push(record);
      return {
        setTemplateImage: (isTemplate) => {
          record.isTemplate = isTemplate;
        },
        isTemplateImage: () => record.isTemplate,
      };
    },
    createTray: (): HostTray => {
      const clickListeners: Array<() => void> = [];
      const rightClickListeners: Array<() => void> = [];
      const tray: FakeHostTray = {
        destroyed: false,
        poppedMenus: [],
        onClick: (fn) => clickListeners.push(fn),
        onRightClick: (fn) => rightClickListeners.push(fn),
        getBounds: () => ({ x: 1120, y: 0, width: 28, height: 22 }),
        popUpContextMenu: (items) => {
          tray.poppedMenus.push(items);
        },
        setToolTip: () => {},
        destroy: () => {
          tray.destroyed = true;
        },
        triggerClick: () => {
          for (const fn of clickListeners) fn();
        },
        triggerRightClick: () => {
          for (const fn of rightClickListeners) fn();
        },
      };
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
    getUserDataPath: () => dataDir,
    openExternal: async (url) => {
      openedExternalUrls.push(url);
    },
    clearPartitionStorage: async (partition) => {
      clearedPartitions.push(partition);
    },
    safeStorage: {
      isAsyncEncryptionAvailable: async () => encryptionAvailable,
      encryptStringAsync: async (plainText) => {
        encryptCalls.push(plainText);
        return Buffer.from(`enc-v1:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8');
      },
      decryptStringAsync: async (encrypted) => {
        decryptCalls.push(encrypted);
        if (decryptError) {
          throw decryptError;
        }
        const raw = encrypted.toString('utf8');
        if (!raw.startsWith('enc-v1:')) {
          throw new Error('Invalid vault blob');
        }
        return {
          result: Buffer.from(raw.slice('enc-v1:'.length), 'base64').toString('utf8'),
          shouldReEncrypt,
        };
      },
    },
    now: () => (options.now ? options.now() : Date.now()),
  };

  const discordTransport: DiscordTransport = {
    isConnected: () => discordConnected,
    ...(options.supportsDiscordConnect
      ? {
          connect: async (clientId: string) => {
            connectCalls.push(clientId);
            if (!discordOnline || failNextConnect) {
              failNextConnect = false;
              discordConnected = false;
              throw new Error('Could not connect to Discord client');
            }
            discordConnected = true;
            connectedClientId = clientId;
          },
          disconnect: async () => {
            disconnectCalls.push(Date.now());
            discordConnected = false;
            connectedClientId = null;
          },
        }
      : {}),
    setActivity: async (activity) => {
      if (!discordConnected) {
        throw new Error('Discord IPC is not connected');
      }
      discordEvents.push({ type: 'set', activity });
    },
    clearActivity: async () => {
      if (!discordConnected) return;
      discordEvents.push({ type: 'clear' });
    },
    onDisconnected: (listener) => {
      disconnectListeners.add(listener);
      return () => {
        disconnectListeners.delete(listener);
      };
    },
  };

  const invoke = async <T = AppShellState>(channel: string, ...args: unknown[]): Promise<T> => {
    const handler = ipcHandlers.get(channel);
    if (!handler) {
      throw new Error(`Missing IPC handler: ${channel}`);
    }
    return (await handler({}, ...args)) as T;
  };

  return {
    dataDir,
    host,
    discordTransport,
    fetchImpl: options.fetchImpl ?? vi.fn(async () => new Response('{}', { status: 500 })),
    dockCalls,
    loginItemCalls,
    openedExternalUrls,
    clearedPartitions,
    encryptCalls,
    decryptCalls,
    connectCalls,
    disconnectCalls,
    discordEvents,
    createdWindows,
    createdTrays,
    createdImages,
    sentMessages,
    oauthWindows,
    ipcHandlers,
    getQuitCount: () => quitCount,
    getConnectedClientId: () => connectedClientId,
    setEncryptionAvailable: (next: boolean) => {
      encryptionAvailable = next;
    },
    setShouldReEncrypt: (next: boolean) => {
      shouldReEncrypt = next;
    },
    setDecryptError: (err: Error | null) => {
      decryptError = err;
    },
    setDiscordConnected: (next: boolean) => {
      discordConnected = next;
    },
    setDiscordOnline: (next: boolean) => {
      discordOnline = next;
    },
    simulateUnexpectedDisconnect: () => {
      discordOnline = false;
      discordConnected = false;
      connectedClientId = null;
      for (const listener of [...disconnectListeners]) {
        listener();
      }
    },
    triggerSecondInstance: () => secondInstanceListener?.(),
    triggerBeforeQuit: () => beforeQuitListener?.(),
    triggerWindowAllClosed: () => windowAllClosedListener?.(),
    invoke,
  };
}

/** Seeds an encrypted Auth Session vault and optional settings.json inside a scratch data directory. */
export function seedAuthenticatedVault(
  dataDir: string,
  options: { targetNsaId?: string | null; coralTokenExpiresAtMs?: number | null } = {},
): void {
  const vaultPayload = {
    sessionToken: 'sess-seeded',
    coralAccessToken: 'coral-seeded-v1',
    coralTokenExpiresAtMs: options.coralTokenExpiresAtMs ?? Date.now() + 7_200_000,
    activeFProvider: 'imink',
    watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherAccount' },
    nsoVersion: '2.10.1',
  };
  const encoded = Buffer.from(JSON.stringify(vaultPayload), 'utf8').toString('base64');
  fs.writeFileSync(path.join(dataDir, 'auth-session.vault'), `enc-v1:${encoded}`, 'utf8');

  if (options.targetNsaId !== undefined) {
    fs.writeFileSync(
      path.join(dataDir, 'settings.json'),
      JSON.stringify({ fProviderCustomUrl: null, targetNsaId: options.targetNsaId }, null, 2),
      'utf8',
    );
  }
}
