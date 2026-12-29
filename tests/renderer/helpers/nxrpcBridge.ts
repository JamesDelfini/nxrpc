import { vi } from 'vitest';
import type { NxrpcApi } from '../../../src/shared/ipc';
import type {
  ActivityToggleSettings,
  AppShellState,
  PresencePreviewState,
  PreviewMode,
} from '../../../src/shared/types';

/** Builds a realistic PresencePreviewState snapshot for a given PreviewMode with exact Discord IPC JSON. */
export function makePreviewSnapshot(
  mode: PreviewMode,
  options: { baseNow?: number; overrides?: Partial<PresencePreviewState> } = {},
): PresencePreviewState {
  const baseNow = options.baseNow ?? 1_700_000_000_000;
  const startSec = Math.floor((baseNow - 90_000) / 1000);
  const mkwPayload: Record<string, unknown> = {
    type: 0,
    status_display_type: 2,
    details: 'Mario Kart World',
    state: 'Online Knockout Tour · 24 Players',
    timestamps: { start: startSec },
    assets: {
      large_image: 'switch2_default',
      large_text: 'Mario Kart World',
    },
    buttons: [{ label: 'Get nxrpc', url: 'https://github.com/JamesDelfini/nxrpc' }],
  };

  const byMode: Record<PreviewMode, PresencePreviewState> = {
    live: {
      mode: 'live',
      targetName: 'Alex Switch',
      platform: 'Switch 2',
      gameName: 'Mario Kart World',
      sysDescription: 'Online Knockout Tour · 24 Players',
      imageUri: null,
      startedAtEpochMs: baseNow - 90_000,
      graceRemainingSec: null,
      syncedSecondsAgo: 6,
      outgoingDiscordPayload: mkwPayload,
    },
    grace: {
      mode: 'grace',
      targetName: 'Alex Switch',
      platform: 'Switch 2',
      gameName: 'Mario Kart World',
      sysDescription: 'Online Knockout Tour · 24 Players',
      imageUri: null,
      startedAtEpochMs: baseNow - 90_000,
      graceRemainingSec: 138,
      syncedSecondsAgo: 10,
      outgoingDiscordPayload: mkwPayload,
    },
    discord_offline: {
      mode: 'discord_offline',
      targetName: 'Alex Switch',
      platform: 'Switch',
      gameName: 'The Legend of Zelda: Tears of the Kingdom',
      sysDescription: 'Exploring Hyrule',
      imageUri: null,
      startedAtEpochMs: baseNow - 3_661_000,
      graceRemainingSec: null,
      syncedSecondsAgo: 4,
      outgoingDiscordPayload: {
        queuedForDiscordReconnect: {
          type: 0,
          status_display_type: 2,
          details: 'The Legend of Zelda: Tears of the Kingdom',
          state: 'Exploring Hyrule',
          timestamps: { start: Math.floor((baseNow - 3_661_000) / 1000) },
          assets: {
            large_image: 'switch_default',
            large_text: 'The Legend of Zelda: Tears of the Kingdom',
          },
          buttons: [{ label: 'Get nxrpc', url: 'https://github.com/JamesDelfini/nxrpc' }],
        },
      },
    },
    paused: {
      mode: 'paused',
      targetName: 'Alex Switch',
      platform: 'Switch 2',
      gameName: 'Mario Kart World',
      sysDescription: 'Online Knockout Tour · 24 Players',
      imageUri: null,
      startedAtEpochMs: baseNow - 90_000,
      graceRemainingSec: null,
      syncedSecondsAgo: 3,
      outgoingDiscordPayload: null,
    },
    idle: {
      mode: 'idle',
      targetName: 'Alex Switch',
      platform: 'Switch 2',
      gameName: null,
      sysDescription: null,
      imageUri: null,
      startedAtEpochMs: null,
      graceRemainingSec: null,
      syncedSecondsAgo: 12,
      outgoingDiscordPayload: null,
    },
  };

  return { ...byMode[mode], ...options.overrides };
}

/** Builds a clean AppShellState snapshot for Renderer tests via the window.nxrpc seam. */
export function makeAppShellState(
  mode: PreviewMode = 'idle',
  overrides: Partial<AppShellState> = {},
): AppShellState {
  const settings: ActivityToggleSettings = {
    publishRpc: mode !== 'paused',
    showSysDescription: true,
    showGithubButton: true,
    showInDock: false,
    launchAtLogin: false,
    autoUpdate: true,
  };

  return {
    platform: 'darwin',
    preview:
      mode === 'idle' && !overrides.preview
        ? {
            mode: 'idle',
            targetName: 'Target Profile',
            platform: null,
            gameName: null,
            sysDescription: null,
            imageUri: null,
            startedAtEpochMs: null,
            graceRemainingSec: null,
            syncedSecondsAgo: 0,
            outgoingDiscordPayload: null,
          }
        : makePreviewSnapshot(mode),
    settings,
    auth: {
      status: 'authenticated',
      hasSessionToken: true,
      pendingSystemBrowserUrl: false,
      activeFProvider: 'nxapi-znca-api',
      watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherAccount' },
      errorMessage: null,
      reauthPrompt: null,
    },
    target: {
      selectedNsaId: null,
      profile: null,
      snapshot: null,
      notFoundOnFriendList: false,
    },
    friends: {
      status: 'idle',
      items: [],
      lastFetchedAtMs: null,
      errorMessage: null,
    },
    polling: {
      status: 'idle',
      intervalSec: null,
      consecutiveFailures: 0,
      nextPollAtMs: null,
      backoffUntilMs: null,
      errorMessage: null,
    },
    gracePeriodSec: 180,
    fProviderCustomUrl: null,
    nxapiAuthClientId: null,
    zncaConsentAccepted: false,
    onboardingCompleted: true,
    discordClientId: null,
    update: {
      status: 'idle',
      currentVersion: '1.3.1',
      latestVersion: null,
      releaseUrl: null,
      assetName: null,
      assetKind: null,
      downloadProgress: null,
      lastCheckedAtMs: null,
      errorMessage: null,
      dismissedVersion: null,
      manualActionOnly: false,
    },
    popoverVisible: false,
    fullWindowVisible: true,
    ...overrides,
  };
}

export interface NxrpcBridgeHandlers {
  updateSettings?: (current: AppShellState, patch: Partial<ActivityToggleSettings>) => AppShellState;
  pollNow?: (current: AppShellState) => AppShellState;
  openOAuthSystemBrowser?: (current: AppShellState) => AppShellState;
  submitOAuthRedirectUrl?: (current: AppShellState, url: string) => AppShellState;
  retryAuthSession?: (current: AppShellState) => AppShellState;
  signOut?: (current: AppShellState) => AppShellState;
  setFProviderUrl?: (current: AppShellState, url: string | null) => AppShellState;
  setNxapiAuthClientId?: (current: AppShellState, clientId: string | null) => AppShellState;
  setZncaConsentAccepted?: (current: AppShellState, accepted: boolean) => AppShellState;
  completeOnboarding?: (current: AppShellState) => AppShellState;
  setDiscordClientId?: (current: AppShellState, clientId: string | null) => AppShellState;
  setGracePeriodSec?: (current: AppShellState, seconds: number) => AppShellState;
  refreshFriendList?: (current: AppShellState) => AppShellState;
  selectTargetProfile?: (current: AppShellState, nsaId: string | null) => AppShellState;
  checkForUpdates?: (current: AppShellState) => AppShellState;
  downloadUpdate?: (current: AppShellState) => AppShellState;
  installUpdate?: (current: AppShellState) => AppShellState;
  dismissUpdate?: (current: AppShellState) => AppShellState;
}

/** Installs a stateful `window.nxrpc` contextBridge test stub and returns control handles. */
export function installNxrpcBridge(
  initialState: AppShellState,
  handlers: NxrpcBridgeHandlers = {},
) {
  let state = initialState;
  const listeners = new Set<(next: AppShellState) => void>();

  const publish = (next: AppShellState) => {
    state = next;
    for (const fn of listeners) fn(next);
  };

  const api: NxrpcApi = {
    getShellState: vi.fn(async () => state),
    updateSettings: vi.fn(async (patch) => {
      publish(
        handlers.updateSettings
          ? handlers.updateSettings(state, patch)
          : { ...state, settings: { ...state.settings, ...patch } },
      );
      return state;
    }),
    pollNow: vi.fn(async () => {
      publish(
        handlers.pollNow
          ? handlers.pollNow(state)
          : { ...state, preview: { ...state.preview, syncedSecondsAgo: 0 } },
      );
      return state;
    }),
    openOAuthSystemBrowser: vi.fn(async () => {
      if (handlers.openOAuthSystemBrowser) publish(handlers.openOAuthSystemBrowser(state));
      return state;
    }),
    submitOAuthRedirectUrl: vi.fn(async (url) => {
      if (handlers.submitOAuthRedirectUrl) publish(handlers.submitOAuthRedirectUrl(state, url));
      return state;
    }),
    retryAuthSession: vi.fn(async () => {
      if (handlers.retryAuthSession) publish(handlers.retryAuthSession(state));
      return state;
    }),
    signOut: vi.fn(async () => {
      if (handlers.signOut) publish(handlers.signOut(state));
      return state;
    }),
    setFProviderUrl: vi.fn(async (url) => {
      publish(
        handlers.setFProviderUrl
          ? handlers.setFProviderUrl(state, url)
          : { ...state, fProviderCustomUrl: url },
      );
      return state;
    }),
    setNxapiAuthClientId: vi.fn(async (clientId) => {
      publish(
        handlers.setNxapiAuthClientId
          ? handlers.setNxapiAuthClientId(state, clientId)
          : { ...state, nxapiAuthClientId: clientId },
      );
      return state;
    }),
    setZncaConsentAccepted: vi.fn(async (accepted) => {
      publish(
        handlers.setZncaConsentAccepted
          ? handlers.setZncaConsentAccepted(state, accepted)
          : { ...state, zncaConsentAccepted: accepted },
      );
      return state;
    }),
    completeOnboarding: vi.fn(async () => {
      publish(
        handlers.completeOnboarding
          ? handlers.completeOnboarding(state)
          : { ...state, onboardingCompleted: true },
      );
      return state;
    }),
    setDiscordClientId: vi.fn(async (clientId) => {
      publish(
        handlers.setDiscordClientId
          ? handlers.setDiscordClientId(state, clientId)
          : { ...state, discordClientId: clientId },
      );
      return state;
    }),
    setGracePeriodSec: vi.fn(async (seconds) => {
      publish(
        handlers.setGracePeriodSec
          ? handlers.setGracePeriodSec(state, seconds)
          : { ...state, gracePeriodSec: seconds },
      );
      return state;
    }),
    refreshFriendList: vi.fn(async () => {
      if (handlers.refreshFriendList) publish(handlers.refreshFriendList(state));
      return state;
    }),
    selectTargetProfile: vi.fn(async (nsaId) => {
      if (handlers.selectTargetProfile) publish(handlers.selectTargetProfile(state, nsaId));
      return state;
    }),
    openFullWindow: vi.fn(async () => {}),
    hidePopover: vi.fn(async () => {}),
    checkForUpdates: vi.fn(async () => {
      if (handlers.checkForUpdates) publish(handlers.checkForUpdates(state));
      return state;
    }),
    downloadUpdate: vi.fn(async () => {
      if (handlers.downloadUpdate) publish(handlers.downloadUpdate(state));
      return state;
    }),
    installUpdate: vi.fn(async () => {
      if (handlers.installUpdate) publish(handlers.installUpdate(state));
      return state;
    }),
    dismissUpdate: vi.fn(async () => {
      publish(
        handlers.dismissUpdate
          ? handlers.dismissUpdate(state)
          : {
              ...state,
              update: {
                ...state.update,
                dismissedVersion: state.update.latestVersion,
              },
            },
      );
      return state;
    }),
    quit: vi.fn(async () => {}),
    subscribe: vi.fn((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
  };

  window.nxrpc = api;
  return {
    api,
    publish,
    getState: () => state,
  };
}
