import fs from 'node:fs';
import path from 'node:path';
import type { ConsolePlatform, SanitizedFriendEntry, SanitizedFriendGame } from '../shared/types';
import { getActivePresenceGame } from '../shared/presence';
import { writeFileAtomicSync } from './atomicFile';
import { createIdleBasePresence, type SanitizedBasePresence } from './previewState';
import { DEFAULT_GRACE_PERIOD_SEC } from './settingsStore';

export const PLAY_SESSION_FILENAME = 'play-session.json';

export interface ActivePlaySession {
  targetNsaId: string;
  titleKey: string;
  gameName: string;
  sysDescription: string | null;
  imageUri: string | null;
  platform: ConsolePlatform | null;
  startedAtEpochMs: number;
  lastSeenPlayingAtMs: number;
  graceStartedAtMs: number | null;
  graceExpiresAtMs: number | null;
  isRestoredCandidate?: boolean;
}

export interface PersistedPlaySession {
  targetNsaId: string;
  titleKey: string;
  startedAt: number;
  lastSeenPlayingAt: number;
}

/**
 * Persists strictly active Play Session metadata (`targetNsaId`, `titleKey`, `startedAt`,
 * `lastSeenPlayingAt`) to disk without profile details or playtime history.
 */
export class PlaySessionStore {
  private readonly filePath: string;
  private hasFileOnDisk: boolean | null = null;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, PLAY_SESSION_FILENAME);
  }

  load(): PersistedPlaySession | null {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      this.hasFileOnDisk = true;
      const parsed = JSON.parse(raw) as Partial<PersistedPlaySession>;
      if (
        !parsed ||
        typeof parsed.targetNsaId !== 'string' ||
        parsed.targetNsaId.trim().length === 0 ||
        typeof parsed.titleKey !== 'string' ||
        parsed.titleKey.trim().length === 0 ||
        typeof parsed.startedAt !== 'number' ||
        !Number.isFinite(parsed.startedAt) ||
        typeof parsed.lastSeenPlayingAt !== 'number' ||
        !Number.isFinite(parsed.lastSeenPlayingAt)
      ) {
        return null;
      }
      return {
        targetNsaId: parsed.targetNsaId,
        titleKey: parsed.titleKey,
        startedAt: parsed.startedAt,
        lastSeenPlayingAt: parsed.lastSeenPlayingAt,
      };
    } catch {
      this.hasFileOnDisk = false;
      return null;
    }
  }

  save(playSession: PersistedPlaySession): void {
    const payload: PersistedPlaySession = {
      targetNsaId: playSession.targetNsaId,
      titleKey: playSession.titleKey,
      startedAt: playSession.startedAt,
      lastSeenPlayingAt: playSession.lastSeenPlayingAt,
    };
    writeFileAtomicSync(this.filePath, JSON.stringify(payload, null, 2));
    this.hasFileOnDisk = true;
  }

  clear(): void {
    if (this.hasFileOnDisk === false) {
      return;
    }
    fs.rmSync(this.filePath, { force: true });
    this.hasFileOnDisk = false;
  }

  /** Persists active playing metadata or clears disk state when no Play Session is active. */
  syncActiveSession(playSession: ActivePlaySession | null): void {
    if (!playSession) {
      this.clear();
      return;
    }
    if (playSession.graceExpiresAtMs === null) {
      this.save({
        targetNsaId: playSession.targetNsaId,
        titleKey: playSession.titleKey,
        startedAt: playSession.startedAtEpochMs,
        lastSeenPlayingAt: playSession.lastSeenPlayingAtMs,
      });
    }
  }
}

/** Updates a non-idle base presence mode to match current Discord IPC connectivity. */
export function resolveActiveBaseFromDiscord(
  playSession: ActivePlaySession | null,
  base: SanitizedBasePresence,
  discordConnected: boolean,
): SanitizedBasePresence {
  if (!playSession || playSession.isRestoredCandidate) {
    return base;
  }
  const onlineMode = playSession.graceExpiresAtMs !== null ? 'grace' : 'live';
  return {
    ...base,
    baseMode: discordConnected ? onlineMode : 'discord_offline',
  };
}

/** Returns whether an active Play Session is currently inside a Grace Period countdown. */
export function isPlaySessionInGrace(playSession: ActivePlaySession | null): boolean {
  return playSession !== null && playSession.graceExpiresAtMs !== null;
}

/** Returns remaining milliseconds before Grace Period expiry, or null when not in Grace Period. */
export function getGraceTimerDelayMs(
  playSession: ActivePlaySession | null,
  nowMs: number,
): number | null {
  if (!playSession || playSession.graceExpiresAtMs === null) {
    return null;
  }
  return Math.max(0, playSession.graceExpiresAtMs - nowMs);
}

/** Recomputes Grace Period expiry after the user updates `gracePeriodSec` while in Grace Period. */
export function recomputeActiveGracePeriod(
  playSession: ActivePlaySession | null,
  base: SanitizedBasePresence,
  nowMs: number,
  gracePeriodMs: number,
): { playSession: ActivePlaySession | null; base: SanitizedBasePresence; expired: boolean } {
  if (!playSession || playSession.graceStartedAtMs === null) {
    return { playSession, base, expired: false };
  }
  const nextExpiresAt = playSession.graceStartedAtMs + gracePeriodMs;
  if (gracePeriodMs <= 0 || nowMs >= nextExpiresAt) {
    return { playSession: null, base, expired: true };
  }
  return {
    playSession: { ...playSession, graceExpiresAtMs: nextExpiresAt },
    base: {
      ...base,
      graceRemainingSec: Math.max(0, Math.ceil((nextExpiresAt - nowMs) / 1000)),
      graceExpiresAtEpochMs: nextExpiresAt,
    },
    expired: false,
  };
}

/** Projects the live Play Session countdown and sync age onto a sanitized preview base record. */
export function buildPreviewBaseSnapshot(
  playSession: ActivePlaySession | null,
  base: SanitizedBasePresence,
  nowMs: number,
  lastSyncAtMs: number | null,
): SanitizedBasePresence {
  const hasVisibleGrace = playSession !== null && !playSession.isRestoredCandidate;
  const graceExpiresAtEpochMs = hasVisibleGrace
    ? (playSession.graceExpiresAtMs ?? base.graceExpiresAtEpochMs ?? null)
    : (base.graceExpiresAtEpochMs ?? null);
  const graceRemainingSec =
    hasVisibleGrace && playSession.graceExpiresAtMs != null
      ? Math.max(0, Math.ceil((playSession.graceExpiresAtMs - nowMs) / 1000))
      : base.graceRemainingSec;

  return {
    ...base,
    graceRemainingSec,
    graceExpiresAtEpochMs,
    syncedSecondsAgo:
      lastSyncAtMs !== null ? Math.max(0, Math.floor((nowMs - lastSyncAtMs) / 1000)) : base.syncedSecondsAgo,
    syncedAtEpochMs: lastSyncAtMs,
  };
}

/**
 * Rehydrates a persisted Play Session candidate on startup if the bound Target Profile matches
 * and elapsed time since `lastSeenPlayingAt` is within the configured Grace Period.
 */
export function restorePlaySessionCandidate(
  persisted: PersistedPlaySession | null,
  selectedNsaId: string | null,
  nowMs: number,
  gracePeriodMs: number,
): ActivePlaySession | null {
  if (!persisted || !selectedNsaId || persisted.targetNsaId !== selectedNsaId) {
    return null;
  }
  if (gracePeriodMs <= 0 || nowMs - persisted.lastSeenPlayingAt >= gracePeriodMs) {
    return null;
  }
  return {
    targetNsaId: persisted.targetNsaId,
    titleKey: persisted.titleKey,
    gameName: '',
    sysDescription: null,
    imageUri: null,
    platform: null,
    startedAtEpochMs: persisted.startedAt,
    lastSeenPlayingAtMs: persisted.lastSeenPlayingAt,
    graceStartedAtMs: persisted.lastSeenPlayingAt,
    graceExpiresAtMs: persisted.lastSeenPlayingAt + gracePeriodMs,
    isRestoredCandidate: true,
  };
}

/** Canonical title identifier across polls (`shopUri || name`). */
export function getTitleKey(game: SanitizedFriendGame): string {
  const shopUri = game.shopUri?.trim();
  return shopUri && shopUri.length > 0 ? shopUri : game.name;
}

export interface TargetPresenceEvaluation {
  session: ActivePlaySession | null;
  base: SanitizedBasePresence;
}

/**
 * Evaluates a sanitized Target Profile friend entry against the current Play Session
 * and configurable Grace Period, returning the updated Play Session and base presence state.
 */
export function evaluateTargetPresence(
  target: SanitizedFriendEntry | null,
  currentPlaySession: ActivePlaySession | null,
  nowMs: number,
  discordConnected: boolean,
  gracePeriodMs: number = DEFAULT_GRACE_PERIOD_SEC * 1000,
): TargetPresenceEvaluation {
  if (!target) {
    return {
      session: null,
      base: createIdleBasePresence(),
    };
  }

  const game = getActivePresenceGame(target.presence.state, target.presence.game);
  if (!game) {
    if (
      currentPlaySession !== null &&
      currentPlaySession.targetNsaId === target.nsaId &&
      gracePeriodMs > 0
    ) {
      const graceStartedAtMs = currentPlaySession.graceStartedAtMs ?? nowMs;
      const graceExpiresAtMs = currentPlaySession.graceExpiresAtMs ?? graceStartedAtMs + gracePeriodMs;
      if (nowMs < graceExpiresAtMs) {
        if (currentPlaySession.isRestoredCandidate) {
          return {
            session: {
              ...currentPlaySession,
              graceStartedAtMs,
              graceExpiresAtMs,
            },
            base: createIdleBasePresence(target.name, target.presence.platform),
          };
        }
        return {
          session: {
            ...currentPlaySession,
            graceStartedAtMs,
            graceExpiresAtMs,
          },
          base: {
            baseMode: discordConnected ? 'grace' : 'discord_offline',
            targetName: target.name,
            platform: currentPlaySession.platform ?? target.presence.platform,
            gameName: currentPlaySession.gameName,
            sysDescription: currentPlaySession.sysDescription,
            imageUri: currentPlaySession.imageUri,
            startedAtEpochMs: currentPlaySession.startedAtEpochMs,
            graceRemainingSec: Math.max(0, Math.ceil((graceExpiresAtMs - nowMs) / 1000)),
            graceExpiresAtEpochMs: graceExpiresAtMs,
            syncedSecondsAgo: 0,
          },
        };
      }
    }

    return {
      session: null,
      base: createIdleBasePresence(target.name, target.presence.platform),
    };
  }

  const titleKey = getTitleKey(game);
  const withinGrace =
    currentPlaySession !== null &&
    (currentPlaySession.graceExpiresAtMs === null || nowMs < currentPlaySession.graceExpiresAtMs);
  const preserveExisting =
    withinGrace &&
    currentPlaySession.targetNsaId === target.nsaId &&
    currentPlaySession.titleKey === titleKey;

  const startedAtEpochMs = preserveExisting ? currentPlaySession.startedAtEpochMs : nowMs;

  return {
    session: {
      targetNsaId: target.nsaId,
      titleKey,
      gameName: game.name,
      sysDescription: game.sysDescription,
      imageUri: game.imageUri,
      platform: target.presence.platform,
      startedAtEpochMs,
      lastSeenPlayingAtMs: nowMs,
      graceStartedAtMs: null,
      graceExpiresAtMs: null,
      isRestoredCandidate: false,
    },
    base: {
      baseMode: discordConnected ? 'live' : 'discord_offline',
      targetName: target.name,
      platform: target.presence.platform,
      gameName: game.name,
      sysDescription: game.sysDescription,
      imageUri: game.imageUri,
      startedAtEpochMs,
      graceRemainingSec: null,
      graceExpiresAtEpochMs: null,
      syncedSecondsAgo: 0,
    },
  };
}
