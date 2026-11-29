import { IPC_CHANNELS } from '../shared/ipc';
import type {
  ActivityToggleSettings,
  AppShellState,
  FriendPickerState,
  PreviewMode,
  TargetProfileState,
} from '../shared/types';
import { createAuthController } from './authController';
import { createNoopDiscordTransport, type DiscordTransport } from './discordTransport';
import type { ElectronHost, Rectangle } from './electronHost';
import { CoralFriendListError, fetchSanitizedFriendList, toPresenceSnapshot } from './nintendoFriends';
import { evaluateTargetPresence, type ActivePlaySession } from './playSession';
import {
  buildDiscordActivityInput,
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
  const fetchFn = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const discordTransport = options.discordTransport ?? createNoopDiscordTransport();
  const settingsStore = new SettingsStore(dataDir);

  let friendsState: FriendPickerState = {
    status: 'idle',
    items: [],
    lastFetchedAtMs: null,
    errorMessage: null,
  };
  let targetState: TargetProfileState = {
    selectedNsaId: null,
    profile: null,
    snapshot: null,
    notFoundOnFriendList: false,
  };
  let activePlaySession: ActivePlaySession | null = null;
  let hasPublishedActivity = false;

  let authController!: ReturnType<typeof createAuthController>;

  const clearDiscordPresence = async (): Promise<void> => {
    hasPublishedActivity = false;
    if (discordTransport.isConnected()) {
      await discordTransport.clearActivity().catch(() => {});
    }
  };

  const syncDiscordActivity = async (): Promise<void> => {
    if (!discordTransport.isConnected()) {
      return;
    }
    const activity = buildDiscordActivityInput(activeBase, settings);
    if (activity) {
      await discordTransport.setActivity?.(activity).catch(() => {});
      hasPublishedActivity = true;
    } else if (hasPublishedActivity) {
      await clearDiscordPresence();
    }
  };

  const resolveTargetFromFriends = async (): Promise<void> => {
    const selectedNsaId = targetState.selectedNsaId;
    if (!selectedNsaId) {
      return;
    }

    const matched = friendsState.items.find((friend) => friend.nsaId === selectedNsaId) ?? null;
    if (matched) {
      const now = host.now();
      const evaluated = evaluateTargetPresence(
        matched,
        activePlaySession,
        now,
        discordTransport.isConnected(),
      );
      activePlaySession = evaluated.session;
      activeBase = evaluated.base;
      targetState = {
        selectedNsaId,
        profile: matched,
        snapshot: toPresenceSnapshot(matched, now),
        notFoundOnFriendList: false,
      };
      await syncDiscordActivity();
      return;
    }

    if (friendsState.status === 'loaded') {
      activePlaySession = null;
      activeBase = toIdleBasePresence({ ...activeBase, targetName: 'Target Profile' });
      targetState = {
        selectedNsaId,
        profile: null,
        snapshot: null,
        notFoundOnFriendList: true,
      };
      await clearDiscordPresence();
    }
  };

  const fetchFriendsWithAutoRefresh = async () => {
    let credential = authController.getCoralCredential();
    if (!credential) {
      return null;
    }
    if (credential.coralTokenExpiresAtMs != null && host.now() >= credential.coralTokenExpiresAtMs) {
      const ok = await authController.refreshCoralSession();
      if (!ok) return null;
      credential = authController.getCoralCredential();
      if (!credential) return null;
    }

    try {
      return await fetchSanitizedFriendList(
        fetchFn,
        credential.coralAccessToken,
        credential.nsoVersion,
      );
    } catch (error) {
      if (error instanceof CoralFriendListError && error.kind === 'coral_token_expired') {
        const ok = await authController.refreshCoralSession();
        if (!ok) return null;
        const freshCredential = authController.getCoralCredential();
        if (!freshCredential) return null;
        return await fetchSanitizedFriendList(
          fetchFn,
          freshCredential.coralAccessToken,
          freshCredential.nsoVersion,
        );
      }
      throw error;
    }
  };

  const refreshFriendList = async (broadcast = true): Promise<void> => {
    if (!authController.getCoralCredential()) {
      return;
    }

    friendsState = { ...friendsState, status: 'loading', errorMessage: null };
    try {
      const items = await fetchFriendsWithAutoRefresh();
      if (items !== null) {
        friendsState = {
          status: 'loaded',
          items,
          lastFetchedAtMs: host.now(),
          errorMessage: null,
        };
        await resolveTargetFromFriends();
      }
    } catch (error) {
      friendsState = {
        ...friendsState,
        status: 'error',
        errorMessage: error instanceof CoralFriendListError || error instanceof Error
          ? error.message
          : 'Failed to load friend list.',
      };
    }
    if (broadcast) {
      broadcastState();
    }
  };

  authController = createAuthController({
    host,
    vault: new TokenVault(dataDir, host.safeStorage),
    settingsStore,
    discordTransport,
    fetchFn,
    onStateChanged: () => {
      broadcastState();
    },
    onAuthenticated: async () => {
      await refreshFriendList(false);
    },
    onSignedOut: () => {
      activePlaySession = null;
      hasPublishedActivity = false;
      activeBase = toIdleBasePresence(activeBase);
      friendsState = { status: 'idle', items: [], lastFetchedAtMs: null, errorMessage: null };
      targetState = {
        selectedNsaId: null,
        profile: null,
        snapshot: null,
        notFoundOnFriendList: false,
      };
    },
  });
  await authController.init();
  const persistedConfig = await settingsStore.load();
  targetState = {
    ...targetState,
    selectedNsaId: persistedConfig.targetNsaId,
  };
  if (authController.getSnapshot().auth.status === 'authenticated') {
    await refreshFriendList(false);
  }

  getState = (): AppShellState => {
    const authSnapshot = authController.getSnapshot();
    return {
      preview: toPresencePreviewState(activeBase, settings),
      settings: { ...settings },
      auth: authSnapshot.auth,
      target: { ...targetState },
      friends: { ...friendsState, items: [...friendsState.items] },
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

  const updateSettings = async (patch: Partial<ActivityToggleSettings>): Promise<AppShellState> => {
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
    if (targetState.selectedNsaId) {
      await syncDiscordActivity();
    }
    return broadcastState();
  };

  const pollNow = async (): Promise<AppShellState> => {
    if (authController.getSnapshot().auth.status === 'authenticated') {
      await refreshFriendList(true);
      return getState();
    }
    activeBase = {
      ...activeBase,
      syncedSecondsAgo: 0,
    };
    return broadcastState();
  };

  const selectTargetProfile = async (rawNsaId: string | null): Promise<AppShellState> => {
    const nextNsaId = typeof rawNsaId === 'string' && rawNsaId.trim().length > 0 ? rawNsaId.trim() : null;
    if (nextNsaId === targetState.selectedNsaId) {
      return getState();
    }

    const previousSelectedNsaId = targetState.selectedNsaId;
    activePlaySession = null;
    activeBase = toIdleBasePresence({ ...activeBase, targetName: 'Target Profile' });
    if (previousSelectedNsaId !== null || hasPublishedActivity) {
      await clearDiscordPresence();
    }

    await settingsStore.update({ targetNsaId: nextNsaId });

    if (nextNsaId === null) {
      targetState = {
        selectedNsaId: null,
        profile: null,
        snapshot: null,
        notFoundOnFriendList: false,
      };
      return broadcastState();
    }

    targetState = {
      selectedNsaId: nextNsaId,
      profile: null,
      snapshot: null,
      notFoundOnFriendList: false,
    };
    await resolveTargetFromFriends();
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
  host.handleIpc(IPC_CHANNELS.REFRESH_FRIEND_LIST, async () => {
    await refreshFriendList(true);
    return getState();
  });
  host.handleIpc(IPC_CHANNELS.SELECT_TARGET_PROFILE, async (_event, nsaId) =>
    selectTargetProfile(typeof nsaId === 'string' ? nsaId : null),
  );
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
