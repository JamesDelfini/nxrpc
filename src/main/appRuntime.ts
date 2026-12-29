import { IPC_CHANNELS } from '../shared/ipc';
import type { ActivityToggleSettings, AppShellState } from '../shared/types';
import { createAuthController } from './authController';
import { createDiscordController } from './discordController';
import { createNoopDiscordTransport, type DiscordTransport } from './discordTransport';
import type { ElectronHost, HostTray, Rectangle } from './electronHost';
import {
  isNintendoProtocolUrl,
  isOAuthRedirectUrl,
  NINTENDO_REDIRECT_SCHEME,
} from './nintendoAuth';
import { PlaySessionStore } from './playSession';
import { createPollingController, type PollingController } from './pollingController';
import { createIdleBasePresence, toPresencePreviewState } from './previewState';
import { SettingsStore } from './settingsStore';
import { TokenVault } from './tokenVault';
import {
  createSwitchTemplateRepresentations,
  createSwitchWindowsTrayRepresentations,
} from './trayIcon';
import { createUpdateController, type UpdateController } from './updateController';

const POPOVER_WIDTH = 344;
const POPOVER_HEIGHT = 368;
const POPOVER_SCREEN_MARGIN = 8;
const POPOVER_TRAY_GAP = 4;
const POPOVER_BLUR_REOPEN_SUPPRESS_MS = 250;
const HIDDEN_STARTUP_ARG = '--hidden';
const WINDOWS_TITLE_BAR_OVERLAY = {
  color: '#191c25',
  symbolColor: '#f2f4f8',
  height: 40,
} as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function formatTrayTooltip(state: AppShellState): string {
  if (state.auth.status !== 'authenticated') {
    return 'nxrpc — Sign in to Watcher Account';
  }
  if (!state.settings.publishRpc || state.preview.mode === 'paused') {
    return 'nxrpc — RPC Paused';
  }
  if (state.preview.mode === 'grace') {
    return state.preview.gameName
      ? `nxrpc — Grace Period (${state.preview.gameName})`
      : 'nxrpc — Grace Period';
  }
  if (
    (state.preview.mode === 'live' || state.preview.mode === 'discord_offline') &&
    state.preview.gameName
  ) {
    return `nxrpc — Playing ${state.preview.gameName}`;
  }
  return 'nxrpc — Idle';
}

function computePopoverBounds(trayBounds: Rectangle, workArea: Rectangle): Rectangle {
  const workLeft = workArea.x;
  const workTop = workArea.y;
  const workRight = workArea.x + workArea.width;
  const workBottom = workArea.y + workArea.height;

  const minX = workLeft + POPOVER_SCREEN_MARGIN;
  const maxX = Math.max(minX, workRight - POPOVER_WIDTH - POPOVER_SCREEN_MARGIN);
  const minY = workTop;
  const maxY = Math.max(minY, workBottom - POPOVER_HEIGHT - POPOVER_TRAY_GAP);
  const maxMarginY = Math.max(minY, workBottom - POPOVER_HEIGHT - POPOVER_SCREEN_MARGIN);

  if (trayBounds.width <= 0 || trayBounds.height <= 0) {
    return { x: maxX, y: maxMarginY, width: POPOVER_WIDTH, height: POPOVER_HEIGHT };
  }

  const trayCenterX = trayBounds.x + trayBounds.width / 2;
  const trayCenterY = trayBounds.y + trayBounds.height / 2;

  if (trayCenterX < workLeft || trayCenterX >= workRight) {
    const x = trayCenterX < workLeft ? minX : maxX;
    const minSideY = Math.min(maxMarginY, workTop + POPOVER_SCREEN_MARGIN);
    const y = clamp(Math.round(trayCenterY - POPOVER_HEIGHT / 2), minSideY, maxMarginY);
    return { x, y, width: POPOVER_WIDTH, height: POPOVER_HEIGHT };
  }

  const x = clamp(Math.round(trayCenterX - POPOVER_WIDTH / 2), minX, maxX);
  const shouldOpenAbove =
    trayCenterY >= workBottom ||
    (trayCenterY >= workTop && trayCenterY >= workTop + workArea.height / 2);
  const rawY = shouldOpenAbove
    ? trayBounds.y - POPOVER_HEIGHT - POPOVER_TRAY_GAP
    : Math.max(workTop, trayBounds.y + trayBounds.height + POPOVER_TRAY_GAP);
  const y = clamp(rawY, minY, maxY);

  return { x, y, width: POPOVER_WIDTH, height: POPOVER_HEIGHT };
}

function findProtocolUrlArg(argv?: readonly string[]): string | null {
  if (!argv) {
    return null;
  }
  for (const arg of argv) {
    if (typeof arg === 'string' && isNintendoProtocolUrl(arg)) {
      return arg.trim();
    }
  }
  return null;
}

export interface AppRuntimeOptions {
  preloadPath: string;
  vaultDir?: string;
  fetch?: typeof globalThis.fetch;
  discordTransport?: DiscordTransport;
  random?: () => number;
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
  const dataDir = options.vaultDir ?? host.getUserDataPath();
  const fetchFn = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const discordTransport = options.discordTransport ?? createNoopDiscordTransport();
  const randomFn = options.random ?? (() => Math.random());
  const settingsStore = new SettingsStore(dataDir);
  const playSessionStore = new PlaySessionStore(dataDir);
  const persistedConfig = await settingsStore.load();
  let onboardingCompleted = Boolean(persistedConfig.onboardingCompleted);

  let settings: ActivityToggleSettings = {
    publishRpc: true,
    showSysDescription: persistedConfig.showSysDescription ?? true,
    showGithubButton: persistedConfig.showGithubButton ?? true,
    showInDock: persistedConfig.showInDock ?? false,
    launchAtLogin: persistedConfig.launchAtLogin ?? false,
    autoUpdate: persistedConfig.autoUpdate ?? true,
  };

  const isWindows = host.platform === 'win32';
  const isMac = host.platform === 'darwin';
  const startupArgs = host.getStartupArgs();
  const coldStartProtocolUrl = findProtocolUrlArg(startupArgs);
  const startHiddenOnWindows = isWindows && startupArgs.includes(HIDDEN_STARTUP_ARG);
  const syncLaunchAtLogin = (enabled: boolean): void => {
    if (isWindows) {
      host.setLaunchAtLogin(enabled, { args: [HIDDEN_STARTUP_ARG] });
    } else {
      host.setLaunchAtLogin(enabled);
    }
  };

  if (isMac) {
    host.setDockVisible(settings.showInDock);
  }
  syncLaunchAtLogin(settings.launchAtLogin);

  const webPreferences = {
    preload: options.preloadPath,
    sandbox: true as const,
    contextIsolation: true as const,
    nodeIntegration: false as const,
  };

  const fullWindow = host.createWindow({
    kind: 'full',
    width: 780,
    height: 640,
    minWidth: 640,
    minHeight: 500,
    show: false,
    frame: true,
    resizable: true,
    title: 'nxrpc',
    ...(isWindows
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: { ...WINDOWS_TITLE_BAR_OVERLAY },
          autoHideMenuBar: true,
        }
      : {
          titleBarStyle: 'hiddenInset' as const,
        }),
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

  let tray: HostTray | null = null;
  let lastTooltip = '';
  const syncTrayTooltip = (state: AppShellState): void => {
    if (!tray || isQuitting) return;
    const nextTooltip = formatTrayTooltip(state);
    if (nextTooltip === lastTooltip) return;
    lastTooltip = nextTooltip;
    tray.setToolTip(nextTooltip);
  };

  let getState!: () => AppShellState;
  const broadcastState = (): AppShellState => {
    const nextState = getState();
    syncTrayTooltip(nextState);
    for (const win of [popoverWindow, fullWindow]) {
      if (!win.isDestroyed()) {
        win.send(IPC_CHANNELS.SHELL_STATE_CHANGED, nextState);
      }
    }
    return nextState;
  };

  let pollingController!: PollingController;
  let updateController!: UpdateController;

  const discordController = createDiscordController({
    discordTransport,
    settingsStore,
    getPublishContext: () => pollingController.getDiscordPublishContext(),
    onConnectivityChanged: (connected) => {
      pollingController.handleDiscordConnectivityChanged(connected);
    },
    onStateChanged: () => {
      broadcastState();
    },
  });

  const authController = createAuthController({
    host,
    vault: new TokenVault(dataDir, host.safeStorage, host.platform),
    settingsStore,
    clearDiscordPresence: () => discordController.clearPresence(),
    fetchFn,
    onStateChanged: () => {
      broadcastState();
    },
    onAuthenticated: async () => {
      await pollingController.onAuthenticated();
    },
    onSignedOut: () => {
      pollingController.onSignedOut();
    },
  });

  pollingController = createPollingController({
    host,
    authController,
    discordController,
    settingsStore,
    playSessionStore,
    fetchFn,
    randomFn,
    initialBase: createIdleBasePresence(),
    getSettings: () => settings,
    onStateChanged: () => {
      broadcastState();
    },
  });

  await authController.init();
  await discordController.init(persistedConfig.discordClientId ?? null);
  await pollingController.init(persistedConfig);

  if (
    !onboardingCompleted &&
    (authController.getSnapshot().auth.status === 'authenticated' ||
      persistedConfig.targetNsaId !== null ||
      (persistedConfig.discordClientId ?? null) !== null)
  ) {
    onboardingCompleted = true;
    await settingsStore.update({ onboardingCompleted: true });
  }

  let openFullWindowRef = () => {};
  let quitRef = () => {};
  updateController = createUpdateController({
    host,
    dataDir,
    fetchFn,
    getAutoUpdate: () => settings.autoUpdate,
    onStateChanged: () => {
      broadcastState();
    },
    onOpenFullWindow: () => {
      openFullWindowRef();
    },
    onQuit: () => {
      quitRef();
    },
  });
  await updateController.init();

  getState = (): AppShellState => {
    const authSnapshot = authController.getSnapshot();
    const pollingSnapshot = pollingController.getSnapshot();
    return {
      platform: host.platform,
      preview: toPresencePreviewState(pollingSnapshot.previewBase, settings),
      settings: { ...settings },
      auth: authSnapshot.auth,
      target: pollingSnapshot.target,
      friends: pollingSnapshot.friends,
      polling: pollingSnapshot.polling,
      gracePeriodSec: pollingSnapshot.gracePeriodSec,
      fProviderCustomUrl: authSnapshot.fProviderCustomUrl,
      nxapiAuthClientId: authSnapshot.nxapiAuthClientId,
      zncaConsentAccepted: authSnapshot.zncaConsentAccepted,
      onboardingCompleted,
      discordClientId: discordController.getClientId(),
      update: updateController.getState(),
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

  let lastPopoverBlurHideAtMs: number | null = null;

  popoverWindow.onBlur(() => {
    if (!popoverWindow.isVisible()) return;
    lastPopoverBlurHideAtMs = host.now();
    popoverWindow.hide();
    broadcastState();
  });

  const createPlatformTrayImage = (darkTheme: boolean) => {
    if (isWindows) {
      return host.createTemplateImage(
        createSwitchWindowsTrayRepresentations(darkTheme ? 'dark' : 'light'),
      );
    }
    const templateImage = host.createTemplateImage(createSwitchTemplateRepresentations());
    templateImage.setTemplateImage(true);
    return templateImage;
  };

  let lastDarkTheme = host.isDarkTheme();
  const initialTooltip = formatTrayTooltip(getState());
  lastTooltip = initialTooltip;
  const createdTray = host.createTray(createPlatformTrayImage(lastDarkTheme), initialTooltip);
  tray = createdTray;
  const unsubscribeThemeUpdated = isWindows
    ? host.onThemeUpdated(() => {
        if (isQuitting) return;
        const nextDarkTheme = host.isDarkTheme();
        if (nextDarkTheme === lastDarkTheme) return;
        lastDarkTheme = nextDarkTheme;
        createdTray.setImage(createPlatformTrayImage(nextDarkTheme));
      })
    : null;

  const openFullWindow = () => {
    lastPopoverBlurHideAtMs = null;
    popoverWindow.hide();
    fullWindow.show();
    fullWindow.focus();
    broadcastState();
  };
  openFullWindowRef = openFullWindow;

  const hidePopover = () => {
    lastPopoverBlurHideAtMs = null;
    popoverWindow.hide();
    broadcastState();
  };

  const togglePopover = () => {
    if (popoverWindow.isVisible()) {
      hidePopover();
      return;
    }
    if (lastPopoverBlurHideAtMs !== null) {
      const elapsedMs = host.now() - lastPopoverBlurHideAtMs;
      lastPopoverBlurHideAtMs = null;
      if (elapsedMs >= 0 && elapsedMs < POPOVER_BLUR_REOPEN_SUPPRESS_MS) {
        return;
      }
    }
    const trayBounds = createdTray.getBounds();
    const workArea = host.getWorkAreaForPoint({
      x: Math.round(trayBounds.x + trayBounds.width / 2),
      y: Math.round(trayBounds.y + trayBounds.height / 2),
    });
    popoverWindow.setBounds(computePopoverBounds(trayBounds, workArea));
    popoverWindow.show();
    popoverWindow.focus();
    broadcastState();
  };

  const updateSettings = async (patch: Partial<ActivityToggleSettings>): Promise<AppShellState> => {
    const prevShowInDock = settings.showInDock;
    const prevLaunchAtLogin = settings.launchAtLogin;
    const prevShowSysDescription = settings.showSysDescription;
    const prevShowGithubButton = settings.showGithubButton;
    const prevAutoUpdate = settings.autoUpdate;
    const prevPublishRpc = settings.publishRpc;
    const nextSettings = { ...settings };
    for (const key of [
      'publishRpc',
      'showSysDescription',
      'showGithubButton',
      'showInDock',
      'launchAtLogin',
      'autoUpdate',
    ] as const) {
      if (typeof patch[key] === 'boolean') {
        nextSettings[key] = patch[key];
      }
    }
    settings = nextSettings;
    if (isMac && settings.showInDock !== prevShowInDock) {
      host.setDockVisible(settings.showInDock);
    }
    if (settings.launchAtLogin !== prevLaunchAtLogin) {
      syncLaunchAtLogin(settings.launchAtLogin);
    }
    if (settings.autoUpdate !== prevAutoUpdate) {
      updateController.onAutoUpdateChanged(settings.autoUpdate);
    }
    if (
      settings.showInDock !== prevShowInDock ||
      settings.launchAtLogin !== prevLaunchAtLogin ||
      settings.showSysDescription !== prevShowSysDescription ||
      settings.showGithubButton !== prevShowGithubButton ||
      settings.autoUpdate !== prevAutoUpdate
    ) {
      await settingsStore.update({
        showInDock: settings.showInDock,
        launchAtLogin: settings.launchAtLogin,
        showSysDescription: settings.showSysDescription,
        showGithubButton: settings.showGithubButton,
        autoUpdate: settings.autoUpdate,
      });
    }
    const pausedJustNow = prevPublishRpc && !settings.publishRpc;
    if (pollingController.getSnapshot().target.selectedNsaId || pausedJustNow) {
      await discordController.syncActivity({ forceClear: pausedJustNow });
    }
    return broadcastState();
  };

  const quit = () => {
    if (isQuitting) {
      return;
    }
    isQuitting = true;
    updateController.applyStagedOnQuitIfEligible();
    updateController.dispose();
    unsubscribeThemeUpdated?.();
    pollingController.dispose();
    discordController.dispose();
    for (const channel of Object.values(IPC_CHANNELS)) {
      if (channel !== IPC_CHANNELS.SHELL_STATE_CHANGED) {
        host.removeIpcHandler(channel);
      }
    }
    createdTray.destroy();
    authController.dispose();
    if (!popoverWindow.isDestroyed()) popoverWindow.close();
    if (!fullWindow.isDestroyed()) fullWindow.close();
    host.quit();
  };
  quitRef = quit;

  host.handleIpc(IPC_CHANNELS.GET_SHELL_STATE, () => getState());
  host.handleIpc(IPC_CHANNELS.UPDATE_SETTINGS, (_event, patch) =>
    updateSettings((patch ?? {}) as Partial<ActivityToggleSettings>),
  );
  host.handleIpc(IPC_CHANNELS.POLL_NOW, async () => {
    await pollingController.pollNow();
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
  host.handleIpc(IPC_CHANNELS.SET_NXAPI_AUTH_CLIENT_ID, async (_event, clientId) => {
    await authController.setNxapiAuthClientId(
      typeof clientId === 'string' || clientId === null ? clientId : null,
    );
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.SET_ZNCA_CONSENT, async (_event, accepted) => {
    await authController.setZncaConsentAccepted(Boolean(accepted));
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.COMPLETE_ONBOARDING, async () => {
    if (!onboardingCompleted) {
      onboardingCompleted = true;
      await settingsStore.update({ onboardingCompleted: true });
    }
    return broadcastState();
  });
  host.handleIpc(IPC_CHANNELS.SET_DISCORD_CLIENT_ID, async (_event, clientId) => {
    await discordController.setClientId(typeof clientId === 'string' ? clientId : null);
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.SET_GRACE_PERIOD, async (_event, seconds) => {
    await pollingController.setGracePeriodSec(typeof seconds === 'number' ? seconds : Number(seconds));
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.REFRESH_FRIEND_LIST, async () => {
    await pollingController.refreshFriends();
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.SELECT_TARGET_PROFILE, async (_event, nsaId) => {
    await pollingController.selectTargetProfile(typeof nsaId === 'string' ? nsaId : null);
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.OPEN_FULL_WINDOW, () => {
    openFullWindow();
  });
  host.handleIpc(IPC_CHANNELS.HIDE_POPOVER, () => {
    hidePopover();
  });
  host.handleIpc(IPC_CHANNELS.CHECK_FOR_UPDATES, async () => {
    await updateController.checkForUpdates({ manual: true });
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.DOWNLOAD_UPDATE, async () => {
    await updateController.downloadUpdate({ manual: true });
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.INSTALL_UPDATE, async () => {
    await updateController.installUpdate();
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.DISMISS_UPDATE, () => {
    updateController.dismissUpdate();
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.QUIT_APP, () => {
    quit();
  });

  createdTray.onClick(togglePopover);
  if (isWindows) {
    createdTray.onDoubleClick(openFullWindow);
  }
  createdTray.onRightClick(() => {
    const updateState = updateController.getState();
    const updateMenuItem =
      updateState.status === 'ready' && updateState.latestVersion
        ? {
            label: updateState.manualActionOnly
              ? `Open Installer (v${updateState.latestVersion})`
              : `Restart & Update (v${updateState.latestVersion})`,
            click: () => {
              void updateController.installUpdate();
            },
          }
        : {
            label: 'Check for Updates',
            click: () => {
              openFullWindow();
              void updateController.checkForUpdates({ manual: true });
            },
          };
    createdTray.popUpContextMenu([
      { label: 'Open Full Window', accelerator: 'CmdOrCtrl+O', click: openFullWindow },
      {
        label: settings.publishRpc ? 'Pause RPC' : 'Resume RPC',
        click: () => {
          void updateSettings({ publishRpc: !settings.publishRpc });
        },
      },
      {
        label: 'Poll Now',
        click: () => {
          void pollingController.pollNow();
        },
      },
      updateMenuItem,
      { type: 'separator' },
      { label: 'Quit', click: quit },
    ]);
  });

  host.onBeforeQuit(() => {
    isQuitting = true;
    updateController.applyStagedOnQuitIfEligible();
    updateController.dispose();
    unsubscribeThemeUpdated?.();
    pollingController.dispose();
    discordController.dispose();
  });

  host.onWindowAllClosed(() => {
    // Menu bar companion stays active after all windows close.
  });

  host.registerProtocolClient?.(NINTENDO_REDIRECT_SCHEME);

  const handleDeepLinkUrl = (url: string): void => {
    const trimmed = url.trim();
    if (!isNintendoProtocolUrl(trimmed)) {
      return;
    }
    openFullWindow();
    if (isOAuthRedirectUrl(trimmed)) {
      void authController.handleOAuthCallbackUrl(trimmed).catch(() => {});
    }
  };

  host.onOpenUrl?.((url) => {
    handleDeepLinkUrl(url);
  });

  host.onSecondInstance((argv) => {
    openFullWindow();
    const callbackUrl = findProtocolUrlArg(argv);
    if (callbackUrl && isOAuthRedirectUrl(callbackUrl)) {
      void authController.handleOAuthCallbackUrl(callbackUrl).catch(() => {});
    }
  });

  await Promise.all([fullWindow.loadView('full'), popoverWindow.loadView('popover')]);

  const shouldOpenFullWindowOnBoot =
    (isWindows && !startHiddenOnWindows) ||
    (isMac && authController.getSnapshot().auth.status !== 'authenticated');

  if (coldStartProtocolUrl) {
    handleDeepLinkUrl(coldStartProtocolUrl);
  } else if (shouldOpenFullWindowOnBoot) {
    openFullWindow();
  }

  return {
    openFullWindow,
    quit,
    getState,
  };
}
