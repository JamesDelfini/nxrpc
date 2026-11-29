import { DEFAULT_DISCORD_CLIENT_ID } from '../shared/constants';
import type {
  ActivityToggleSettings,
  FriendPickerState,
  PollingState,
  TargetProfileState,
} from '../shared/types';
import type { AuthController } from './authController';
import type { DiscordTransport } from './discordTransport';
import type { ElectronHost } from './electronHost';
import { CoralFriendListError, fetchSanitizedFriendList, toPresenceSnapshot } from './nintendoFriends';
import {
  createIdleTargetBase,
  evaluateTargetPresence,
  PlaySessionStore,
  restorePlaySessionCandidate,
  type ActivePlaySession,
} from './playSession';
import { buildDiscordActivityInput, type SanitizedBasePresence } from './previewState';
import {
  DEFAULT_GRACE_PERIOD_SEC,
  normalizeDiscordClientId,
  normalizeGracePeriodSec,
  type PersistedAppConfig,
  type SettingsStore,
} from './settingsStore';

const ACTIVE_POLL_INTERVAL_MS = 30_000;
const IDLE_POLL_INTERVAL_MS = 60_000;
const DISCORD_RECONNECT_INTERVAL_MS = 15_000;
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

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    timer.unref();
  }
}

export interface PollingSnapshot {
  previewBase: SanitizedBasePresence;
  target: TargetProfileState;
  friends: FriendPickerState;
  polling: PollingState;
  gracePeriodSec: number;
  discordClientId: string | null;
}

export interface PollingControllerDeps {
  host: ElectronHost;
  authController: AuthController;
  settingsStore: SettingsStore;
  playSessionStore: PlaySessionStore;
  discordTransport: DiscordTransport;
  fetchFn: typeof globalThis.fetch;
  randomFn: () => number;
  initialBase: SanitizedBasePresence;
  getSettings: () => ActivityToggleSettings;
  onStateChanged: () => void;
}

export interface PollingController {
  init: (persistedConfig: PersistedAppConfig) => Promise<void>;
  getSnapshot: () => PollingSnapshot;
  pollNow: () => Promise<void>;
  refreshFriends: () => Promise<void>;
  onAuthenticated: () => Promise<void>;
  onSignedOut: () => void;
  selectTargetProfile: (rawNsaId: string | null) => Promise<boolean>;
  setGracePeriodSec: (rawSeconds: number) => Promise<void>;
  setDiscordClientId: (rawClientId: string | null) => Promise<void>;
  syncDiscordActivity: (options?: { forceClear?: boolean }) => Promise<void>;
  getActiveBase: () => SanitizedBasePresence;
  setStubBase: (nextBase: SanitizedBasePresence) => void;
  dispose: () => void;
}

/**
 * Coordinates adaptive `/v3/Friend/List` polling, jittered exponential backoff,
 * Target Profile presence evaluation, Grace Period timing, and Play Session persistence.
 */
export function createPollingController(deps: PollingControllerDeps): PollingController {
  let disposed = false;
  let activeBase: SanitizedBasePresence = deps.initialBase;
  let activePlaySession: ActivePlaySession | null = null;
  let hasPublishedActivity = false;
  let gracePeriodSec = DEFAULT_GRACE_PERIOD_SEC;
  let lastSyncAtMs: number | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let discordReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribeDiscordDisconnect: (() => void) | null = null;
  let discordClientIdOverride: string | null = null;
  const getEffectiveDiscordClientId = (): string =>
    discordClientIdOverride ?? DEFAULT_DISCORD_CLIENT_ID;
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

  const clearDiscordReconnectTimer = (): void => {
    if (discordReconnectTimer !== null) {
      clearTimeout(discordReconnectTimer);
      discordReconnectTimer = null;
    }
  };

  const refreshBaseModeFromDiscord = (): void => {
    if (!activePlaySession || activePlaySession.isRestoredCandidate) {
      return;
    }
    const onlineMode = activePlaySession.graceExpiresAtMs !== null ? 'grace' : 'live';
    activeBase = {
      ...activeBase,
      baseMode: deps.discordTransport.isConnected() ? onlineMode : 'discord_offline',
    };
  };

  let attemptDiscordConnect!: () => Promise<void>;

  const scheduleDiscordReconnect = (): void => {
    if (
      disposed ||
      !deps.discordTransport.connect ||
      deps.discordTransport.isConnected() ||
      discordReconnectTimer !== null
    ) {
      return;
    }
    discordReconnectTimer = setTimeout(() => {
      discordReconnectTimer = null;
      if (!disposed) {
        void attemptDiscordConnect();
      }
    }, DISCORD_RECONNECT_INTERVAL_MS);
    unrefTimer(discordReconnectTimer);
  };

  const resetPollingIdle = (): void => {
    clearPollTimer();
    pollingState = {
      status: 'idle',
      intervalSec: null,
      consecutiveFailures: 0,
      nextPollAtMs: null,
      backoffUntilMs: null,
      errorMessage: null,
    };
  };

  const computeAdaptiveIntervalMs = (): number => {
    if (activePlaySession !== null || targetState.snapshot?.state === 'PLAYING') {
      return ACTIVE_POLL_INTERVAL_MS;
    }
    return IDLE_POLL_INTERVAL_MS;
  };

  const clearDiscordPresence = async (): Promise<void> => {
    hasPublishedActivity = false;
    if (deps.discordTransport.isConnected()) {
      await deps.discordTransport.clearActivity().catch(() => {});
    }
  };

  const syncDiscordActivity = async (options?: { forceClear?: boolean }): Promise<void> => {
    refreshBaseModeFromDiscord();
    if (!deps.discordTransport.isConnected()) {
      return;
    }
    const canPublishTarget =
      targetState.selectedNsaId !== null &&
      deps.authController.getSnapshot().auth.status === 'authenticated';
    const activity = canPublishTarget ? buildDiscordActivityInput(activeBase, deps.getSettings()) : null;
    if (activity) {
      try {
        await deps.discordTransport.setActivity?.(activity);
        hasPublishedActivity = true;
      } catch {
        hasPublishedActivity = false;
        if (!deps.discordTransport.isConnected()) {
          refreshBaseModeFromDiscord();
          scheduleDiscordReconnect();
        }
      }
    } else if (hasPublishedActivity || options?.forceClear) {
      await clearDiscordPresence();
    }
  };

  attemptDiscordConnect = async (): Promise<void> => {
    if (disposed || !deps.discordTransport.connect) {
      return;
    }
    try {
      await deps.discordTransport.connect(getEffectiveDiscordClientId());
    } catch {
      // Discord is offline or not running yet; retry on the 15s loop.
    }
    if (disposed) {
      return;
    }
    if (deps.discordTransport.isConnected()) {
      clearDiscordReconnectTimer();
      await syncDiscordActivity();
      if (!disposed) {
        deps.onStateChanged();
      }
    } else {
      scheduleDiscordReconnect();
    }
  };

  const syncPersistedPlaySession = (session: ActivePlaySession | null): void => {
    if (!session) {
      deps.playSessionStore.clear();
      return;
    }
    if (session.graceExpiresAtMs === null) {
      deps.playSessionStore.save({
        targetNsaId: session.targetNsaId,
        titleKey: session.titleKey,
        startedAt: session.startedAtEpochMs,
        lastSeenPlayingAt: session.lastSeenPlayingAtMs,
      });
    }
  };

  let runSerializedPoll!: (broadcast: boolean) => Promise<void>;

  const setTimerForPoll = (delayMs: number, capturedGen: number): void => {
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (!disposed && capturedGen === pollGeneration) {
        void runSerializedPoll(true);
      }
    }, delayMs);
    unrefTimer(pollTimer);
  };

  const scheduleNextPoll = (): void => {
    clearPollTimer();
    if (
      disposed ||
      deps.authController.getSnapshot().auth.status !== 'authenticated' ||
      !targetState.selectedNsaId
    ) {
      resetPollingIdle();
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
    if (
      disposed ||
      deps.authController.getSnapshot().auth.status !== 'authenticated' ||
      !targetState.selectedNsaId
    ) {
      resetPollingIdle();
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

  const handleGraceExpired = async (): Promise<void> => {
    clearGraceTimer();
    if (disposed || !activePlaySession || activePlaySession.graceExpiresAtMs === null) {
      return;
    }
    const targetName = targetState.profile?.name ?? activeBase.targetName;
    const platform = targetState.profile?.presence.platform ?? null;
    activePlaySession = null;
    activeBase = createIdleTargetBase(targetName, platform);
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
    await clearDiscordPresence();
    if (!disposed) {
      deps.onStateChanged();
    }
  };

  const syncGraceTimer = (): void => {
    clearGraceTimer();
    if (disposed || !activePlaySession || activePlaySession.graceExpiresAtMs === null) {
      return;
    }
    const delayMs = Math.max(0, activePlaySession.graceExpiresAtMs - deps.host.now());
    const capturedGen = pollGeneration;
    graceTimer = setTimeout(() => {
      graceTimer = null;
      if (!disposed && capturedGen === pollGeneration) {
        void handleGraceExpired();
      }
    }, delayMs);
    unrefTimer(graceTimer);
  };

  const resolveTargetFromFriends = async (): Promise<void> => {
    const selectedNsaId = targetState.selectedNsaId;
    if (!selectedNsaId) {
      return;
    }

    const matched = friendsState.items.find((friend) => friend.nsaId === selectedNsaId) ?? null;
    if (matched) {
      const now = deps.host.now();
      const evaluated = evaluateTargetPresence(
        matched,
        activePlaySession,
        now,
        deps.discordTransport.isConnected(),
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
      syncPersistedPlaySession(activePlaySession);
      await syncDiscordActivity();
      return;
    }

    if (friendsState.status === 'loaded') {
      clearGraceTimer();
      activePlaySession = null;
      activeBase = createIdleTargetBase('Target Profile', null);
      targetState = {
        selectedNsaId,
        profile: null,
        snapshot: null,
        notFoundOnFriendList: true,
      };
      deps.playSessionStore.clear();
      await clearDiscordPresence();
    }
  };

  const fetchFriendsWithAutoRefresh = async () => {
    if (deps.authController.getSnapshot().auth.status !== 'authenticated') {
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
      const ok = await deps.authController.refreshCoralSession();
      if (!ok) return null;
      credential = deps.authController.getCoralCredential();
      if (!credential) return null;
    }

    try {
      return await fetchSanitizedFriendList(
        deps.fetchFn,
        credential.coralAccessToken,
        credential.nsoVersion,
        deps.host.now(),
      );
    } catch (error) {
      if (error instanceof CoralFriendListError && error.kind === 'coral_token_expired') {
        const ok = await deps.authController.refreshCoralSession();
        if (!ok) return null;
        const freshCredential = deps.authController.getCoralCredential();
        if (!freshCredential) return null;
        return await fetchSanitizedFriendList(
          deps.fetchFn,
          freshCredential.coralAccessToken,
          freshCredential.nsoVersion,
          deps.host.now(),
        );
      }
      throw error;
    }
  };

  const refreshFriendList = async (broadcast = true): Promise<void> => {
    if (
      deps.authController.getSnapshot().auth.status !== 'authenticated' ||
      !deps.authController.getCoralCredential()
    ) {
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
      } else if (deps.authController.getSnapshot().auth.status === 'transient_error') {
        const authErr = deps.authController.getSnapshot().auth.errorMessage;
        friendsState = {
          ...friendsState,
          status: 'error',
          errorMessage: authErr ?? 'Authentication refresh paused.',
        };
        clearPollTimer();
        pollingState = {
          status: 'paused',
          intervalSec: null,
          consecutiveFailures: 0,
          nextPollAtMs: null,
          backoffUntilMs: null,
          errorMessage:
            authErr ?? 'Polling paused: auth refresh failed. Your session_token is preserved.',
        };
      }
    } catch (error) {
      if (disposed || capturedGen !== pollGeneration) {
        return;
      }
      const message =
        error instanceof CoralFriendListError || error instanceof Error
          ? error.message
          : 'Failed to load friend list.';
      friendsState = {
        ...friendsState,
        status: 'error',
        errorMessage: message,
      };
      if (targetState.selectedNsaId) {
        scheduleBackoffPoll(error);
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
    discordClientIdOverride = persistedConfig.discordClientId ?? null;
    targetState = {
      ...targetState,
      selectedNsaId: persistedConfig.targetNsaId,
    };
    unsubscribeDiscordDisconnect =
      deps.discordTransport.onDisconnected?.(() => {
        if (disposed) {
          return;
        }
        hasPublishedActivity = false;
        refreshBaseModeFromDiscord();
        deps.onStateChanged();
        scheduleDiscordReconnect();
      }) ?? null;
    if (deps.discordTransport.connect) {
      await deps.discordTransport.connect(getEffectiveDiscordClientId()).catch(() => {});
      if (!deps.discordTransport.isConnected()) {
        scheduleDiscordReconnect();
      }
    }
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
    if (deps.authController.getSnapshot().auth.status === 'authenticated') {
      await runSerializedPoll(false);
    }
  };

  const pollNow = async (): Promise<void> => {
    const authSnapshot = deps.authController.getSnapshot().auth;
    if (authSnapshot.status === 'transient_error' && authSnapshot.hasSessionToken) {
      await deps.authController.retryAuthSession();
      return;
    }
    if (authSnapshot.status === 'authenticated') {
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
    resetPollingIdle();
    clearGraceTimer();
    const previousSelectedNsaId = targetState.selectedNsaId;
    activePlaySession = null;
    activeBase = createIdleTargetBase('Target Profile', null);
    deps.playSessionStore.clear();
    if (previousSelectedNsaId !== null || hasPublishedActivity) {
      await clearDiscordPresence();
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
    if (activePlaySession && activePlaySession.graceStartedAtMs !== null) {
      const nextExpiresAt = activePlaySession.graceStartedAtMs + gracePeriodSec * 1000;
      const now = deps.host.now();
      if (gracePeriodSec <= 0 || now >= nextExpiresAt) {
        activePlaySession = { ...activePlaySession, graceExpiresAtMs: nextExpiresAt };
        await handleGraceExpired();
        return;
      }
      activePlaySession = { ...activePlaySession, graceExpiresAtMs: nextExpiresAt };
      activeBase = {
        ...activeBase,
        graceRemainingSec: Math.max(0, Math.ceil((nextExpiresAt - now) / 1000)),
        graceExpiresAtEpochMs: nextExpiresAt,
      };
      syncGraceTimer();
    }
    deps.onStateChanged();
  };

  const setDiscordClientId = async (rawClientId: string | null): Promise<void> => {
    const nextOverride = normalizeDiscordClientId(rawClientId);
    const prevEffective = getEffectiveDiscordClientId();
    discordClientIdOverride = nextOverride;
    await deps.settingsStore.update({ discordClientId: nextOverride });

    if (getEffectiveDiscordClientId() === prevEffective) {
      deps.onStateChanged();
      return;
    }

    clearDiscordReconnectTimer();
    hasPublishedActivity = false;
    await deps.discordTransport.disconnect?.().catch(() => {});
    if (deps.discordTransport.connect) {
      await attemptDiscordConnect();
      return;
    }
    refreshBaseModeFromDiscord();
    await syncDiscordActivity();
    deps.onStateChanged();
  };

  const onSignedOut = (): void => {
    pollGeneration += 1;
    resetPollingIdle();
    clearGraceTimer();
    lastSyncAtMs = null;
    activePlaySession = null;
    hasPublishedActivity = false;
    activeBase = createIdleTargetBase(activeBase.targetName, activeBase.platform);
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
    resetPollingIdle();
    clearGraceTimer();
    clearDiscordReconnectTimer();
    unsubscribeDiscordDisconnect?.();
    unsubscribeDiscordDisconnect = null;
    void deps.discordTransport.disconnect?.().catch(() => {});
  };

  const getSnapshot = (): PollingSnapshot => {
    const currentNow = deps.host.now();
    const graceRemainingSec =
      activePlaySession?.graceExpiresAtMs != null && !activePlaySession.isRestoredCandidate
        ? Math.max(0, Math.ceil((activePlaySession.graceExpiresAtMs - currentNow) / 1000))
        : activeBase.graceRemainingSec;
    return {
      previewBase: {
        ...activeBase,
        graceRemainingSec,
        graceExpiresAtEpochMs:
          activePlaySession && !activePlaySession.isRestoredCandidate
            ? (activePlaySession.graceExpiresAtMs ?? activeBase.graceExpiresAtEpochMs ?? null)
            : (activeBase.graceExpiresAtEpochMs ?? null),
        syncedSecondsAgo:
          lastSyncAtMs !== null
            ? Math.max(0, Math.floor((currentNow - lastSyncAtMs) / 1000))
            : activeBase.syncedSecondsAgo,
        syncedAtEpochMs: lastSyncAtMs,
      },
      target: { ...targetState },
      friends: { ...friendsState, items: [...friendsState.items] },
      polling: { ...pollingState },
      gracePeriodSec,
      discordClientId: discordClientIdOverride,
    };
  };

  return {
    init,
    getSnapshot,
    pollNow,
    refreshFriends: () => runSerializedPoll(true),
    onAuthenticated: () => runSerializedPoll(false),
    onSignedOut,
    selectTargetProfile,
    setGracePeriodSec,
    setDiscordClientId,
    syncDiscordActivity,
    getActiveBase: () => activeBase,
    setStubBase: (nextBase) => {
      activeBase = nextBase;
    },
    dispose,
  };
}
