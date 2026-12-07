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
import type { AppPlatform, AppShellState, AppWindowKind } from '../../../src/shared/types';
import { IPC_CHANNELS } from '../../../src/shared/ipc';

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

export interface FakeHostImageRecord {
  representations: TemplateImageRepresentation[];
  isTemplate: boolean;
}

export interface FakeHostTray extends HostTray {
  destroyed: boolean;
  poppedMenus: TrayMenuItem[][];
  currentImage: FakeHostImageRecord;
  imageHistory: FakeHostImageRecord[];
  currentTooltip: string;
  tooltipHistory: string[];
  triggerClick: () => void;
  triggerDoubleClick: () => void;
  triggerRightClick: () => void;
}

export interface RuntimeHarnessOptions {
  platform?: AppPlatform;
  startupArgs?: string[];
  darkTheme?: boolean;
  trayBounds?: Rectangle;
  workArea?: Rectangle;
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
  let darkTheme = options.darkTheme ?? true;
  let trayBounds: Rectangle = options.trayBounds ?? { x: 1120, y: 0, width: 28, height: 22 };
  let workArea: Rectangle = options.workArea ?? { x: 0, y: 25, width: 1440, height: 875 };
  let quitCount = 0;

  let secondInstanceListener: ((argv?: string[]) => void) | null = null;
  let openUrlListener: ((url: string) => void) | null = null;
  let beforeQuitListener: (() => void) | null = null;
  let windowAllClosedListener: (() => void) | null = null;
  const themeUpdatedListeners = new Set<() => void>();

  const dockCalls: boolean[] = [];
  const loginItemCalls: boolean[] = [];
  const loginItemCallDetails: Array<{ enabled: boolean; args?: string[] }> = [];
  const registeredProtocols: string[] = [];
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
  const createdImages: FakeHostImageRecord[] = [];
  const imageRecords = new WeakMap<HostImage, FakeHostImageRecord>();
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
    platform: options.platform ?? 'darwin',
    getStartupArgs: () => [...(options.startupArgs ?? [])],
    isDarkTheme: () => darkTheme,
    onThemeUpdated: (listener) => {
      themeUpdatedListeners.add(listener);
      return () => {
        themeUpdatedListeners.delete(listener);
      };
    },
    requestSingleInstanceLock: () => options.singleInstanceLock ?? true,
    onSecondInstance: (fn) => {
      secondInstanceListener = fn;
    },
    onOpenUrl: (fn) => {
      openUrlListener = fn;
    },
    registerProtocolClient: (scheme) => {
      registeredProtocols.push(scheme);
      return true;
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
    setLaunchAtLogin: (enabled, loginOptions) => {
      loginItemCalls.push(enabled);
      loginItemCallDetails.push({
        enabled,
        ...(loginOptions?.args ? { args: [...loginOptions.args] } : {}),
      });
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
      const record: FakeHostImageRecord = { representations, isTemplate: false };
      createdImages.push(record);
      const image: HostImage = {
        setTemplateImage: (isTemplate) => {
          record.isTemplate = isTemplate;
        },
        isTemplateImage: () => record.isTemplate,
      };
      imageRecords.set(image, record);
      return image;
    },
    createTray: (image: HostImage, tooltip: string): HostTray => {
      const initialImage = imageRecords.get(image);
      if (!initialImage) {
        throw new Error('Expected HostImage created by createTemplateImage');
      }
      const clickListeners: Array<() => void> = [];
      const doubleClickListeners: Array<() => void> = [];
      const rightClickListeners: Array<() => void> = [];
      const tray: FakeHostTray = {
        destroyed: false,
        poppedMenus: [],
        currentImage: initialImage,
        imageHistory: [initialImage],
        currentTooltip: tooltip,
        tooltipHistory: [tooltip],
        onClick: (fn) => clickListeners.push(fn),
        onDoubleClick: (fn) => doubleClickListeners.push(fn),
        onRightClick: (fn) => rightClickListeners.push(fn),
        getBounds: () => ({ ...trayBounds }),
        popUpContextMenu: (items) => {
          tray.poppedMenus.push(items);
        },
        setImage: (nextImage) => {
          const nextRecord = imageRecords.get(nextImage);
          if (!nextRecord) {
            throw new Error('Expected HostImage created by createTemplateImage');
          }
          tray.currentImage = nextRecord;
          tray.imageHistory.push(nextRecord);
        },
        setToolTip: (nextTooltip) => {
          tray.currentTooltip = nextTooltip;
          tray.tooltipHistory.push(nextTooltip);
        },
        destroy: () => {
          tray.destroyed = true;
        },
        triggerClick: () => {
          for (const fn of clickListeners) fn();
        },
        triggerDoubleClick: () => {
          for (const fn of doubleClickListeners) fn();
        },
        triggerRightClick: () => {
          for (const fn of rightClickListeners) fn();
        },
      };
      createdTrays.push(tray);
      return tray;
    },
    getWorkAreaForPoint: () => ({ ...workArea }),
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
    loginItemCallDetails,
    registeredProtocols,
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
    triggerSecondInstance: (argv?: string[]) => secondInstanceListener?.(argv),
    triggerOpenUrl: (url: string) => openUrlListener?.(url),
    triggerBeforeQuit: () => beforeQuitListener?.(),
    triggerWindowAllClosed: () => windowAllClosedListener?.(),
    setDarkTheme: (nextDark: boolean) => {
      darkTheme = nextDark;
      for (const listener of [...themeUpdatedListeners]) {
        listener();
      }
    },
    setTrayBounds: (nextBounds: Rectangle) => {
      trayBounds = { ...nextBounds };
    },
    setWorkArea: (nextWorkArea: Rectangle) => {
      workArea = { ...nextWorkArea };
    },
    invoke,
  };
}

/** Encodes JSON into a synthetic non-JSON binary frame so tests exercise Coral v4 `/decrypt-response`. */
export function encodeCoralTestBinary(
  payload: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  const frame = Buffer.concat([
    Buffer.from([0x00]),
    Buffer.from(JSON.stringify(payload), 'utf8'),
  ]);
  return new Response(frame, {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** Handles standard nxapi-auth OAuth discovery/tokens and znca v4 binary crypto endpoints in Main tests. */
export function handleZncaV4TestRequest(
  url: string,
  init?: RequestInit,
  options: { nsoVersion?: string; bearerToken?: string; skipAuth?: boolean } = {},
): Response | null {
  const nsoVersion = options.nsoVersion ?? '3.6.0';
  const bearerToken = options.bearerToken ?? 'nxapi-bearer-test';
  const bodyText = typeof init?.body === 'string' ? init.body : '';

  if (url.includes('/.well-known/oauth-protected-resource')) {
    if (options.skipAuth) {
      return new Response('{}', { status: 404 });
    }
    return new Response(
      JSON.stringify({
        resource: url,
        authorization_servers: ['https://nxapi-auth.fancy.org.uk'],
      }),
      { status: 200 },
    );
  }
  if (url === 'https://nxapi-auth.fancy.org.uk/.well-known/oauth-authorization-server') {
    return new Response(
      JSON.stringify({
        issuer: 'https://nxapi-auth.fancy.org.uk',
        token_endpoint: 'https://nxapi-auth.fancy.org.uk/api/oauth/token',
      }),
      { status: 200 },
    );
  }
  if (url === 'https://nxapi-auth.fancy.org.uk/api/oauth/token') {
    return new Response(
      JSON.stringify({
        token_type: 'Bearer',
        access_token: bearerToken,
        refresh_token: 'nxapi-refresh-test',
        expires_in: 3600,
      }),
      { status: 200 },
    );
  }
  if (url.endsWith('/config')) {
    return new Response(JSON.stringify({ nso_version: nsoVersion }), { status: 200 });
  }
  if (url.endsWith('/f')) {
    let encTokenReq: string | undefined;
    try {
      const parsed = JSON.parse(bodyText) as {
        encrypt_token_request?: { parameter?: Record<string, unknown> };
      };
      if (parsed.encrypt_token_request?.parameter) {
        encTokenReq = Buffer.concat([
          Buffer.from([0x00]),
          Buffer.from(
            JSON.stringify({
              parameter: {
                ...parsed.encrypt_token_request.parameter,
                f: 'v4-f-test',
                timestamp: 1700000001,
                requestId: 'req-v4-test',
              },
            }),
            'utf8',
          ),
        ]).toString('base64');
      }
    } catch {
      encTokenReq = undefined;
    }
    return new Response(
      JSON.stringify({
        f: 'v4-f-test',
        timestamp: 1700000001,
        request_id: 'req-v4-test',
        ...(encTokenReq ? { encrypted_token_request: encTokenReq } : {}),
      }),
      { status: 200 },
    );
  }
  if (url.endsWith('/encrypt-request')) {
    const parsed = JSON.parse(bodyText || '{}') as { data?: string };
    const encoded = Buffer.from(parsed.data ?? '{}', 'utf8').toString('base64url');
    return new Response(JSON.stringify({ data: encoded }), { status: 200 });
  }
  if (url.endsWith('/decrypt-response')) {
    const parsed = JSON.parse(bodyText || '{}') as { data?: string };
    const raw = Buffer.from(parsed.data ?? '', 'base64');
    const jsonBytes = raw[0] === 0x00 ? raw.subarray(1) : raw;
    return new Response(jsonBytes.toString('utf8'), {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    });
  }
  return null;
}

/** Accepts hosted nxapi-znca-api disclosure and configures a test Public Client ID on a test harness. */
export async function acceptZncaOnboarding(
  harness: ReturnType<typeof createRuntimeTestHarness>,
  clientId = 'test-nxapi-client',
): Promise<void> {
  await harness.invoke(IPC_CHANNELS.SET_ZNCA_CONSENT, true);
  await harness.invoke(IPC_CHANNELS.SET_NXAPI_AUTH_CLIENT_ID, clientId);
}

/** Seeds an encrypted Auth Session vault and optional settings.json inside a scratch data directory. */
export function seedAuthenticatedVault(
  dataDir: string,
  options: {
    targetNsaId?: string | null;
    coralTokenExpiresAtMs?: number | null;
    discordClientId?: string | null;
    discordSwitchClientId?: string | null;
    discordSwitch2ClientId?: string | null;
  } = {},
): void {
  const vaultPayload = {
    sessionToken: 'sess-seeded',
    coralAccessToken: 'coral-seeded-v1',
    coralTokenExpiresAtMs: options.coralTokenExpiresAtMs ?? Date.now() + 7_200_000,
    activeFProvider: 'nxapi-znca-api',
    watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherAccount' },
    nsoVersion: '3.6.0',
  };
  const encoded = Buffer.from(JSON.stringify(vaultPayload), 'utf8').toString('base64');
  fs.writeFileSync(path.join(dataDir, 'auth-session.vault'), `enc-v1:${encoded}`, 'utf8');

  fs.writeFileSync(
    path.join(dataDir, 'settings.json'),
    JSON.stringify(
      {
        fProviderCustomUrl: null,
        nxapiAuthClientId: 'test-nxapi-client',
        zncaConsentAccepted: true,
        targetNsaId: options.targetNsaId ?? null,
        ...(options.discordClientId ? { discordClientId: options.discordClientId } : {}),
        ...(options.discordSwitchClientId ? { discordSwitchClientId: options.discordSwitchClientId } : {}),
        ...(options.discordSwitch2ClientId ? { discordSwitch2ClientId: options.discordSwitch2ClientId } : {}),
      },
      null,
      2,
    ),
    'utf8',
  );
}
