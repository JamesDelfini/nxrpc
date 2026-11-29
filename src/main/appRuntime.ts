import { IPC_CHANNELS } from '../shared/ipc';
import type { ActivityToggleSettings, AppShellState, PreviewMode } from '../shared/types';
import { createAuthController } from './authController';
import { createNoopDiscordTransport, type DiscordTransport } from './discordTransport';
import type { ElectronHost, Rectangle } from './electronHost';
import {
  createDefaultBasePresence,
  sanitizeRawPresence,
  toPresencePreviewState,
  type SanitizedBasePresence,
} from './previewState';
import { SettingsStore } from './settingsStore';
import { TokenVault } from './tokenVault';
import { createSwitchTemplateRepresentations } from './trayIcon';

const POPOVER_WIDTH = 344;
const POPOVER_HEIGHT = 368;
const POPOVER_SCREEN_MARGIN = 8;

function computePopoverBounds(trayBounds: Rectangle, workArea: Rectangle): Rectangle {
  const centeredX = Math.round(trayBounds.x + trayBounds.width / 2 - POPOVER_WIDTH / 2);
  const minX = workArea.x + POPOVER_SCREEN_MARGIN;
  const maxX = Math.max(minX, workArea.x + workArea.width - POPOVER_WIDTH - POPOVER_SCREEN_MARGIN);
  const x = Math.max(minX, Math.min(maxX, centeredX));
  const y = Math.max(workArea.y, trayBounds.y + trayBounds.height + 4);
  return { x, y, width: POPOVER_WIDTH, height: POPOVER_HEIGHT };
}

function toIdleBasePresence(base: SanitizedBasePresence): SanitizedBasePresence {
  return {
    ...base,
    baseMode: 'idle',
    gameName: null,
    sysDescription: null,
    imageUri: null,
    startedAtEpochMs: null,
    graceRemainingSec: null,
  };
}

export interface AppRuntimeOptions {
  preloadPath: string;
  initialPresence?: Record<string, unknown>;
  vaultDir?: string;
  fetch?: typeof globalThis.fetch;
  discordTransport?: DiscordTransport;
}

export interface AppRuntime {
  openFullWindow: () => void;
  quit: () => void;
  getState: () => AppShellState;
}

/** Creates and boots the Main-process runtime bound to the supplied OS host seam. */
export async function createAppRuntime(
  host: ElectronHost,
  options: AppRuntimeOptions,
): Promise<AppRuntime | null> {
  if (!host.requestSingleInstanceLock()) {
    host.quit();
    return null;
  }

  let isQuitting = false;
  const nowMs = host.now();
  const parsed = options.initialPresence
    ? sanitizeRawPresence(options.initialPresence, nowMs)
    : { base: createDefaultBasePresence(nowMs), initialPaused: false };

  let activeBase: SanitizedBasePresence = parsed.base;
  const lastNonIdleTemplate: SanitizedBasePresence =
    parsed.base.gameName !== null ? { ...parsed.base } : createDefaultBasePresence(nowMs);

  let settings: ActivityToggleSettings = {
    publishRpc: !parsed.initialPaused,
    showSysDescription: true,
    showConsoleBadge: true,
    showInDock: false,
  };

  host.setDockVisible(settings.showInDock);

  const webPreferences = {
    preload: options.preloadPath,
    sandbox: true as const,
    contextIsolation: true as const,
    nodeIntegration: false as const,
  };

  const fullWindow = host.createWindow({
    kind: 'full',
    width: 720,
    height: 560,
    minWidth: 600,
    minHeight: 460,
    show: false,
    frame: true,
    resizable: true,
    title: 'nxrpc',
    titleBarStyle: 'hiddenInset',
    webPreferences,
  });

  const popoverWindow = host.createWindow({
    kind: 'popover',
    width: POPOVER_WIDTH,
    height: POPOVER_HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    title: 'nxrpc',
    webPreferences,
  });

  let getState!: () => AppShellState;
  const broadcastState = (): AppShellState => {
    const nextState = getState();
    for (const win of [popoverWindow, fullWindow]) {
      if (!win.isDestroyed()) {
        win.send(IPC_CHANNELS.SHELL_STATE_CHANGED, nextState);
      }
    }
    return nextState;
  };

  const dataDir = options.vaultDir ?? host.getUserDataPath();
  const authController = createAuthController({
    host,
    vault: new TokenVault(dataDir, host.safeStorage),
    settingsStore: new SettingsStore(dataDir),
    discordTransport: options.discordTransport ?? createNoopDiscordTransport(),
    fetchFn: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    onStateChanged: () => {
      broadcastState();
    },
    onSignedOut: () => {
      activeBase = toIdleBasePresence(activeBase);
    },
  });
  await authController.init();

  getState = (): AppShellState => {
    const authSnapshot = authController.getSnapshot();
    return {
      preview: toPresencePreviewState(activeBase, settings),
      settings: { ...settings },
      auth: authSnapshot.auth,
      fProviderCustomUrl: authSnapshot.fProviderCustomUrl,
      popoverVisible: popoverWindow.isVisible(),
      fullWindowVisible: fullWindow.isVisible(),
    };
  };

  for (const win of [fullWindow, popoverWindow]) {
    win.onClose((event) => {
      if (!isQuitting) {
        event.preventDefault();
        win.hide();
        broadcastState();
      }
    });
  }

  popoverWindow.onBlur(() => {
    popoverWindow.hide();
    broadcastState();
  });

  const templateImage = host.createTemplateImage(createSwitchTemplateRepresentations());
  templateImage.setTemplateImage(true);
  const tray = host.createTray(templateImage, 'nxrpc');

  const openFullWindow = () => {
    popoverWindow.hide();
    fullWindow.show();
    fullWindow.focus();
    broadcastState();
  };

  const hidePopover = () => {
    popoverWindow.hide();
    broadcastState();
  };

  const togglePopover = () => {
    if (popoverWindow.isVisible()) {
      hidePopover();
      return;
    }
    const trayBounds = tray.getBounds();
    const workArea = host.getWorkAreaForPoint({
      x: Math.round(trayBounds.x + trayBounds.width / 2),
      y: Math.round(trayBounds.y + trayBounds.height / 2),
    });
    popoverWindow.setBounds(computePopoverBounds(trayBounds, workArea));
    popoverWindow.show();
    popoverWindow.focus();
    broadcastState();
  };

  const updateSettings = (patch: Partial<ActivityToggleSettings>): AppShellState => {
    const prevShowInDock = settings.showInDock;
    const nextSettings = { ...settings };
    for (const key of ['publishRpc', 'showSysDescription', 'showConsoleBadge', 'showInDock'] as const) {
      if (typeof patch[key] === 'boolean') {
        nextSettings[key] = patch[key];
      }
    }
    settings = nextSettings;
    if (settings.showInDock !== prevShowInDock) {
      host.setDockVisible(settings.showInDock);
    }
    return broadcastState();
  };

  const pollNow = (): AppShellState => {
    activeBase = {
      ...activeBase,
      syncedSecondsAgo: 0,
    };
    return broadcastState();
  };

  const setPreviewStubMode = (mode: PreviewMode): AppShellState => {
    if (mode === 'paused') {
      settings = { ...settings, publishRpc: false };
      if (!activeBase.gameName) {
        activeBase = { ...lastNonIdleTemplate, baseMode: 'live', graceRemainingSec: null };
      }
      return broadcastState();
    }

    settings = { ...settings, publishRpc: true };
    if (mode === 'idle') {
      activeBase = toIdleBasePresence(activeBase);
      return broadcastState();
    }

    const source = activeBase.gameName ? activeBase : lastNonIdleTemplate;
    activeBase = {
      ...source,
      baseMode: mode,
      graceRemainingSec: mode === 'grace' ? (source.graceRemainingSec ?? 138) : null,
    };
    return broadcastState();
  };

  const quit = () => {
    isQuitting = true;
    for (const channel of Object.values(IPC_CHANNELS)) {
      if (channel !== IPC_CHANNELS.SHELL_STATE_CHANGED) {
        host.removeIpcHandler(channel);
      }
    }
    tray.destroy();
    authController.dispose();
    if (!popoverWindow.isDestroyed()) popoverWindow.close();
    if (!fullWindow.isDestroyed()) fullWindow.close();
    host.quit();
  };

  host.handleIpc(IPC_CHANNELS.GET_SHELL_STATE, () => getState());
  host.handleIpc(IPC_CHANNELS.UPDATE_SETTINGS, (_event, patch) =>
    updateSettings((patch ?? {}) as Partial<ActivityToggleSettings>),
  );
  host.handleIpc(IPC_CHANNELS.POLL_NOW, () => pollNow());
  host.handleIpc(IPC_CHANNELS.SET_PREVIEW_STUB_MODE, (_event, mode) =>
    setPreviewStubMode(mode as PreviewMode),
  );
  host.handleIpc(IPC_CHANNELS.START_OAUTH_WINDOW, async () => {
    await authController.startOAuthWindow();
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER, async () => {
    await authController.openOAuthSystemBrowser();
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL, async (_event, redirectUrl) => {
    await authController.submitOAuthRedirectUrl(typeof redirectUrl === 'string' ? redirectUrl : '');
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.RETRY_AUTH_SESSION, async () => {
    await authController.retryAuthSession();
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.SIGN_OUT, async () => {
    await authController.signOut();
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.SET_F_PROVIDER_URL, async (_event, url) => {
    await authController.setFProviderUrl(typeof url === 'string' || url === null ? url : null);
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.OPEN_FULL_WINDOW, () => {
    openFullWindow();
  });
  host.handleIpc(IPC_CHANNELS.HIDE_POPOVER, () => {
    hidePopover();
  });
  host.handleIpc(IPC_CHANNELS.QUIT_APP, () => {
    quit();
  });

  tray.onClick(togglePopover);
  tray.onRightClick(() => {
    tray.popUpContextMenu([
      { label: 'Open Full Window', accelerator: 'CmdOrCtrl+O', click: openFullWindow },
      { type: 'separator' },
      { label: 'Quit', click: quit },
    ]);
  });

  host.onBeforeQuit(() => {
    isQuitting = true;
  });

  host.onWindowAllClosed(() => {
    // Menu bar companion stays active after all windows close.
  });

  host.onSecondInstance(() => {
    openFullWindow();
  });

  await Promise.all([fullWindow.loadView('full'), popoverWindow.loadView('popover')]);

  return {
    openFullWindow,
    quit,
    getState,
  };
}
