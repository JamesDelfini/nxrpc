import type {
  ActivityToggleSettings,
  AuthSessionState,
  FriendPickerState,
  PollingState,
  TargetProfileState,
} from '../shared/types';
import { getActivePresenceGame } from '../shared/presence';
import type { AuthController } from './authController';
import type { DiscordController, DiscordPublishContext } from './discordController';
import type { ElectronHost } from './electronHost';
import { CoralFriendListError, fetchSanitizedFriendList, toPresenceSnapshot } from './nintendoFriends';
import {
  buildPreviewBaseSnapshot,
  evaluateTargetPresence,
  getGraceTimerDelayMs,
  isPlaySessionInGrace,
  PlaySessionStore,
  recomputeActiveGracePeriod,
  resolveActiveBaseFromDiscord,
  restorePlaySessionCandidate,
  type ActivePlaySession,
} from './playSession';
import { createIdleBasePresence, type SanitizedBasePresence } from './previewState';
import {
  DEFAULT_GRACE_PERIOD_SEC,
  normalizeGracePeriodSec,
  type PersistedAppConfig,
  type SettingsStore,
} from './settingsStore';
import { scheduleUnrefTimeout } from './timers';

const ACTIVE_POLL_INTERVAL_MS = 30_000;
const IDLE_POLL_INTERVAL_MS = 60_000;
const BACKOFF_STEPS_MS = [60_000, 120_000, 300_000, 900_000] as const;
const MAX_BACKOFF_MS = 900_000;

function computeBackoffDelayMs(
  consecutiveFailures: number,
  retryAfterMs: number | null,
  randomFn: () => number,
): number {
  if (retryAfterMs !== null && retryAfterMs > 0) {
    return Math.min(MAX_BACKOFF_MS, Math.max(1_000, retryAfterMs));
  }
  const stepIndex = Math.min(Math.max(0, consecutiveFailures - 1), BACKOFF_STEPS_MS.length - 1);
  const baseMs = BACKOFF_STEPS_MS[stepIndex]!;
  const clampedRandom = Math.min(1, Math.max(0, randomFn()));
  const jitterFactor = 0.85 + 0.3 * clampedRandom;
  return Math.min(MAX_BACKOFF_MS, Math.round(baseMs * jitterFactor));
}

export interface PollingSnapshot {
  previewBase: SanitizedBasePresence;
  target: TargetProfileState;
  friends: FriendPickerState;
  polling: PollingState;
  gracePeriodSec: number;
}

export interface PollingControllerDeps {
  host: ElectronHost;
  authController: AuthController;
  discordController: DiscordController;
  settingsStore: SettingsStore;
  playSessionStore: PlaySessionStore;
  fetchFn: typeof globalThis.fetch;
  randomFn: () => number;
  initialBase: SanitizedBasePresence;
  getSettings: () => ActivityToggleSettings;
  onStateChanged: () => void;
}

export interface PollingController {
  init: (persistedConfig: PersistedAppConfig) => Promise<void>;
  getSnapshot: () => PollingSnapshot;
  getDiscordPublishContext: () => DiscordPublishContext;
  handleDiscordConnectivityChanged: (connected: boolean) => void;
  pollNow: () => Promise<void>;
  refreshFriends: () => Promise<void>;
  onAuthenticated: () => Promise<void>;
  onSignedOut: () => void;
  selectTargetProfile: (rawNsaId: string | null) => Promise<boolean>;
  setGracePeriodSec: (rawSeconds: number) => Promise<void>;
  dispose: () => void;
}

/**
 * Coordinates adaptive `/v4/Friend/List` polling, jittered exponential backoff,
 * Target Profile Presence Snapshot evaluation, and Play Session / Grace Period scheduling.
 */
export function createPollingController(deps: PollingControllerDeps): PollingController {
  let disposed = false;
  let activeBase: SanitizedBasePresence = deps.initialBase;
  let activePlaySession: ActivePlaySession | null = null;
  let gracePeriodSec = DEFAULT_GRACE_PERIOD_SEC;
  let lastSyncAtMs: number | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let pollGeneration = 0;
  let inFlightPoll: Promise<void> | null = null;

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
  let pollingState: PollingState = {
    status: 'idle',
    intervalSec: null,
    consecutiveFailures: 0,
    nextPollAtMs: null,
    backoffUntilMs: null,
    errorMessage: null,
  };

  const getAuthState = (): AuthSessionState => deps.authController.getSnapshot().auth;
  const isAuthenticated = (): boolean => getAuthState().status === 'authenticated';

  const clearPollTimer = (): void => {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const clearGraceTimer = (): void => {
    if (graceTimer !== null) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
  };

  const resetPollingState = (
    status: 'idle' | 'paused',
    errorMessage: string | null = null,
  ): void => {
    clearPollTimer();
    pollingState = {
      status,
      intervalSec: null,
      consecutiveFailures: 0,
      nextPollAtMs: null,
      backoffUntilMs: null,
      errorMessage,
    };
  };

  const pausePolling = (friendError: string, pollingError: string = friendError): void => {
    friendsState = {
      ...friendsState,
      status: 'error',
      errorMessage: friendError,
    };
    resetPollingState('paused', pollingError);
  };

  const computeAdaptiveIntervalMs = (): number => {
    const hasActiveGame =
      targetState.snapshot !== null &&
      getActivePresenceGame(targetState.snapshot.state, targetState.snapshot.game) !== null;
    if (activePlaySession !== null || hasActiveGame) {
      return ACTIVE_POLL_INTERVAL_MS;
    }
    return IDLE_POLL_INTERVAL_MS;
  };

  let runSerializedPoll!: (broadcast: boolean) => Promise<void>;

  const setTimerForPoll = (delayMs: number, capturedGen: number): void => {
    pollTimer = scheduleUnrefTimeout(() => {
      pollTimer = null;
      if (!disposed && capturedGen === pollGeneration) {
        void runSerializedPoll(true);
      }
    }, delayMs);
  };

  const scheduleNextPoll = (): void => {
    clearPollTimer();
    if (disposed || !isAuthenticated() || !targetState.selectedNsaId) {
      resetPollingState('idle');
      return;
    }
    const intervalMs = computeAdaptiveIntervalMs();
    const nextPollAtMs = deps.host.now() + intervalMs;
    pollingState = {
      status: 'active',
      intervalSec: Math.round(intervalMs / 1000),
      consecutiveFailures: 0,
      nextPollAtMs,
      backoffUntilMs: null,
      errorMessage: null,
    };
    setTimerForPoll(intervalMs, pollGeneration);
  };

  const scheduleBackoffPoll = (error: unknown): void => {
    clearPollTimer();
    if (disposed || !isAuthenticated() || !targetState.selectedNsaId) {
      resetPollingState('idle');
      return;
    }
    const consecutiveFailures = pollingState.consecutiveFailures + 1;
    const retryAfterMs = error instanceof CoralFriendListError ? error.retryAfterMs : null;
    const delayMs = computeBackoffDelayMs(consecutiveFailures, retryAfterMs, deps.randomFn);
    const delaySec = Math.round(delayMs / 1000);
    const backoffUntilMs = deps.host.now() + delayMs;
    const statusCode = error instanceof CoralFriendListError ? error.statusCode : null;
    const reason =
      statusCode === 429
        ? 'Rate limited by Nintendo (HTTP 429)'
        : error instanceof Error
          ? error.message
          : 'Friend list polling error';

    pollingState = {
      status: 'backoff',
      intervalSec: delaySec,
      consecutiveFailures,
      nextPollAtMs: backoffUntilMs,
      backoffUntilMs,
      errorMessage: `${reason}. Retrying in ${delaySec}s.`,
    };
    setTimerForPoll(delayMs, pollGeneration);
  };

  const clearExpiredGraceSession = async (): Promise<void> => {
    clearGraceTimer();
    const targetName = targetState.profile?.name ?? activeBase.targetName;
    const platform = targetState.profile?.presence.platform ?? null;
    activePlaySession = null;
    activeBase = createIdleBasePresence(targetName, platform);
    if (pollingState.status === 'active') {
      clearPollTimer();
      const now = deps.host.now();
      const remainingMs = Math.max(1_000, (lastSyncAtMs ?? now) + IDLE_POLL_INTERVAL_MS - now);
      pollingState = {
        ...pollingState,
        intervalSec: Math.round(IDLE_POLL_INTERVAL_MS / 1000),
        nextPollAtMs: now + remainingMs,
      };
      setTimerForPoll(remainingMs, pollGeneration);
    }
    deps.playSessionStore.clear();
    await deps.discordController.clearPresence();
    if (!disposed) {
      deps.onStateChanged();
    }
  };

  const handleGraceExpired = async (): Promise<void> => {
    if (disposed || !isPlaySessionInGrace(activePlaySession)) {
      return;
    }
    await clearExpiredGraceSession();
  };

  const syncGraceTimer = (): void => {
    clearGraceTimer();
    if (disposed) {
      return;
    }
    const delayMs = getGraceTimerDelayMs(activePlaySession, deps.host.now());
    if (delayMs === null) {
      return;
    }
    const capturedGen = pollGeneration;
    graceTimer = scheduleUnrefTimeout(() => {
      graceTimer = null;
      if (!disposed && capturedGen === pollGeneration) {
        void handleGraceExpired();
      }
    }, delayMs);
  };

  const resolveTargetFromFriends = async (): Promise<void> => {
    const selectedNsaId = targetState.selectedNsaId;
    if (!selectedNsaId) {
      return;
    }

    const matched = friendsState.items.find((entry) => entry.nsaId === selectedNsaId) ?? null;
    if (matched) {
      const now = deps.host.now();
      const evaluated = evaluateTargetPresence(
        matched,
        activePlaySession,
        now,
        deps.discordController.isConnected(),
        gracePeriodSec * 1000,
      );
      activePlaySession = evaluated.session;
      activeBase = evaluated.base;
      targetState = {
        selectedNsaId,
        profile: matched,
        snapshot: toPresenceSnapshot(matched, now),
        notFoundOnFriendList: false,
      };
      syncGraceTimer();
      deps.playSessionStore.syncActiveSession(activePlaySession);
      await deps.discordController.syncActivity();
      return;
    }

    if (friendsState.status === 'loaded') {
      clearGraceTimer();
      activePlaySession = null;
      activeBase = createIdleBasePresence();
      targetState = {
        selectedNsaId,
        profile: null,
        snapshot: null,
        notFoundOnFriendList: true,
      };
      deps.playSessionStore.clear();
      await deps.discordController.clearPresence();
    }
  };

  const fetchFriendsWithAutoRefresh = async () => {
    if (!isAuthenticated()) {
      return null;
    }
    let credential = deps.authController.getCoralCredential();
    if (!credential) {
      return null;
    }
    if (
      credential.coralTokenExpiresAtMs != null &&
      deps.host.now() >= credential.coralTokenExpiresAtMs
    ) {
      const ok = await deps.authController.refreshCoralAuthSession();
      if (!ok) return null;
      credential = deps.authController.getCoralCredential();
      if (!credential) return null;
    }

    const zncaContext = deps.authController.getZncaContext();
    const language = deps.authController.getSnapshot().auth.watcherAccount?.language ?? null;

    try {
      return await fetchSanitizedFriendList(
        zncaContext,
        credential.coralAccessToken,
        credential.nsoVersion,
        language,
        deps.host.now(),
      );
    } catch (error) {
      if (error instanceof CoralFriendListError && error.kind === 'coral_token_expired') {
        const ok = await deps.authController.refreshCoralAuthSession();
        if (!ok) return null;
        const freshCredential = deps.authController.getCoralCredential();
        if (!freshCredential) return null;
        return await fetchSanitizedFriendList(
          deps.authController.getZncaContext(),
          freshCredential.coralAccessToken,
          freshCredential.nsoVersion,
          deps.authController.getSnapshot().auth.watcherAccount?.language ?? null,
          deps.host.now(),
        );
      }
      throw error;
    }
  };

  const refreshFriendList = async (broadcast = true): Promise<void> => {
    if (!isAuthenticated() || !deps.authController.getCoralCredential()) {
      return;
    }

    const capturedGen = pollGeneration;
    friendsState = { ...friendsState, status: 'loading', errorMessage: null };
    try {
      const items = await fetchFriendsWithAutoRefresh();
      if (disposed || capturedGen !== pollGeneration) {
        return;
      }
      if (items !== null) {
        const syncNow = deps.host.now();
        lastSyncAtMs = syncNow;
        friendsState = {
          status: 'loaded',
          items,
          lastFetchedAtMs: syncNow,
          errorMessage: null,
        };
        await resolveTargetFromFriends();
        scheduleNextPoll();
      } else {
        const authState = getAuthState();
        if (authState.status === 'transient_error') {
          pausePolling(
            authState.errorMessage ?? 'Authentication refresh paused.',
            authState.errorMessage ??
              'Polling paused: auth refresh failed. Your session_token is preserved.',
          );
        }
      }
    } catch (error) {
      if (disposed || capturedGen !== pollGeneration) {
        return;
      }
      const message =
        error instanceof CoralFriendListError || error instanceof Error
          ? error.message
          : 'Failed to load friend list.';
      if (error instanceof CoralFriendListError && error.kind === 'f_provider_unavailable') {
        pausePolling(message);
      } else {
        friendsState = {
          ...friendsState,
          status: 'error',
          errorMessage: message,
        };
        if (targetState.selectedNsaId) {
          scheduleBackoffPoll(error);
        }
      }
    }
    if (broadcast && !disposed) {
      deps.onStateChanged();
    }
  };

  runSerializedPoll = async (broadcast: boolean): Promise<void> => {
    clearPollTimer();
    const prev = inFlightPoll;
    const current = (async () => {
      if (prev) {
        await prev.catch(() => {});
      }
      if (disposed) {
        return;
      }
      await refreshFriendList(broadcast);
    })();
    inFlightPoll = current;
    try {
      await current;
    } finally {
      if (inFlightPoll === current) {
        inFlightPoll = null;
      }
    }
  };

  const init = async (persistedConfig: PersistedAppConfig): Promise<void> => {
    gracePeriodSec = persistedConfig.gracePeriodSec;
    targetState = {
      ...targetState,
      selectedNsaId: persistedConfig.targetNsaId,
    };
    const persistedPlaySession = deps.playSessionStore.load();
    const restoredCandidate = restorePlaySessionCandidate(
      persistedPlaySession,
      persistedConfig.targetNsaId,
      deps.host.now(),
      gracePeriodSec * 1000,
    );
    if (restoredCandidate) {
      activePlaySession = restoredCandidate;
      syncGraceTimer();
    } else if (persistedPlaySession) {
      deps.playSessionStore.clear();
    }
    if (isAuthenticated()) {
      await runSerializedPoll(false);
    }
  };

  const pollNow = async (): Promise<void> => {
    const authState = getAuthState();
    if (authState.status === 'transient_error' && authState.hasSessionToken) {
      await deps.authController.retryAuthSession();
      return;
    }
    if (authState.status === 'authenticated') {
      await runSerializedPoll(true);
      return;
    }
    activeBase = {
      ...activeBase,
      syncedSecondsAgo: 0,
    };
    deps.onStateChanged();
  };

  const selectTargetProfile = async (rawNsaId: string | null): Promise<boolean> => {
    const nextNsaId =
      typeof rawNsaId === 'string' && rawNsaId.trim().length > 0 ? rawNsaId.trim() : null;
    if (nextNsaId === targetState.selectedNsaId) {
      return false;
    }

    pollGeneration += 1;
    resetPollingState('idle');
    clearGraceTimer();
    const previousSelectedNsaId = targetState.selectedNsaId;
    activePlaySession = null;
    activeBase = createIdleBasePresence();
    deps.playSessionStore.clear();
    if (previousSelectedNsaId !== null || deps.discordController.hasPublished()) {
      await deps.discordController.clearPresence();
    }

    await deps.settingsStore.update({ targetNsaId: nextNsaId });

    if (nextNsaId === null) {
      targetState = {
        selectedNsaId: null,
        profile: null,
        snapshot: null,
        notFoundOnFriendList: false,
      };
      deps.onStateChanged();
      return true;
    }

    targetState = {
      selectedNsaId: nextNsaId,
      profile: null,
      snapshot: null,
      notFoundOnFriendList: false,
    };
    await resolveTargetFromFriends();
    scheduleNextPoll();
    deps.onStateChanged();
    return true;
  };

  const setGracePeriodSec = async (rawSeconds: number): Promise<void> => {
    gracePeriodSec = normalizeGracePeriodSec(rawSeconds);
    await deps.settingsStore.update({ gracePeriodSec });
    const recomputed = recomputeActiveGracePeriod(
      activePlaySession,
      activeBase,
      deps.host.now(),
      gracePeriodSec * 1000,
    );
    if (recomputed.expired) {
      await clearExpiredGraceSession();
      return;
    }
    activePlaySession = recomputed.playSession;
    activeBase = recomputed.base;
    syncGraceTimer();
    deps.onStateChanged();
  };

  const onSignedOut = (): void => {
    pollGeneration += 1;
    resetPollingState('idle');
    clearGraceTimer();
    lastSyncAtMs = null;
    activePlaySession = null;
    deps.discordController.resetPublishedFlag();
    activeBase = createIdleBasePresence();
    friendsState = { status: 'idle', items: [], lastFetchedAtMs: null, errorMessage: null };
    targetState = {
      selectedNsaId: null,
      profile: null,
      snapshot: null,
      notFoundOnFriendList: false,
    };
    deps.playSessionStore.clear();
  };

  const dispose = (): void => {
    disposed = true;
    pollGeneration += 1;
    resetPollingState('idle');
    clearGraceTimer();
  };

  const getSnapshot = (): PollingSnapshot => ({
    previewBase: buildPreviewBaseSnapshot(
      activePlaySession,
      activeBase,
      deps.host.now(),
      lastSyncAtMs,
    ),
    target: { ...targetState },
    friends: { ...friendsState, items: [...friendsState.items] },
    polling: { ...pollingState },
    gracePeriodSec,
  });

  return {
    init,
    getSnapshot,
    getDiscordPublishContext: () => ({
      base: activeBase,
      settings: deps.getSettings(),
      canPublish: targetState.selectedNsaId !== null && isAuthenticated(),
    }),
    handleDiscordConnectivityChanged: (connected: boolean) => {
      activeBase = resolveActiveBaseFromDiscord(activePlaySession, activeBase, connected);
    },
    pollNow,
    refreshFriends: () => runSerializedPoll(true),
    onAuthenticated: () => runSerializedPoll(false),
    onSignedOut,
    selectTargetProfile,
    setGracePeriodSec,
    dispose,
  };
}
