import fs from 'node:fs';
import path from 'node:path';
import type { ConsolePlatform, SanitizedFriendEntry, SanitizedFriendGame } from '../shared/types';
import type { SanitizedBasePresence } from './previewState';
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
 * Persists strictly active Play Session timer metadata (`targetNsaId`, `titleKey`, `startedAt`,
 * `lastSeenPlayingAt`) to disk without friend profile details or playtime history.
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

  save(session: PersistedPlaySession): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const payload: PersistedPlaySession = {
      targetNsaId: session.targetNsaId,
      titleKey: session.titleKey,
      startedAt: session.startedAt,
      lastSeenPlayingAt: session.lastSeenPlayingAt,
    };
    fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tempPath, this.filePath);
    this.hasFileOnDisk = true;
  }

  clear(): void {
    if (this.hasFileOnDisk === false) {
      return;
    }
    fs.rmSync(this.filePath, { force: true });
    this.hasFileOnDisk = false;
  }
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

/** Builds an idle sanitized presence state for a Target Profile. */
export function createIdleTargetBase(
  targetName: string,
  platform: ConsolePlatform | null = null,
): SanitizedBasePresence {
  return {
    baseMode: 'idle',
    targetName,
    platform,
    gameName: null,
    sysDescription: null,
    imageUri: null,
    startedAtEpochMs: null,
    graceRemainingSec: null,
    graceExpiresAtEpochMs: null,
    syncedSecondsAgo: 0,
  };
}

/**
 * Evaluates a sanitized Target Profile friend entry against the current Play Session
 * and configurable Grace Period, returning the updated Play Session and base presence state.
 */
export function evaluateTargetPresence(
  target: SanitizedFriendEntry | null,
  currentSession: ActivePlaySession | null,
  nowMs: number,
  discordConnected: boolean,
  gracePeriodMs: number = DEFAULT_GRACE_PERIOD_SEC * 1000,
): TargetPresenceEvaluation {
  if (!target) {
    return {
      session: null,
      base: createIdleTargetBase('Target Profile', null),
    };
  }

  const game = target.presence.state === 'PLAYING' ? target.presence.game : null;
  if (!game) {
    if (currentSession !== null && currentSession.targetNsaId === target.nsaId && gracePeriodMs > 0) {
      const graceStartedAtMs = currentSession.graceStartedAtMs ?? nowMs;
      const graceExpiresAtMs = currentSession.graceExpiresAtMs ?? graceStartedAtMs + gracePeriodMs;
      if (nowMs < graceExpiresAtMs) {
        if (currentSession.isRestoredCandidate) {
          return {
            session: {
              ...currentSession,
              graceStartedAtMs,
              graceExpiresAtMs,
            },
            base: createIdleTargetBase(target.name, target.presence.platform),
          };
        }
        return {
          session: {
            ...currentSession,
            graceStartedAtMs,
            graceExpiresAtMs,
          },
          base: {
            baseMode: discordConnected ? 'grace' : 'discord_offline',
            targetName: target.name,
            platform: currentSession.platform ?? target.presence.platform,
            gameName: currentSession.gameName,
            sysDescription: currentSession.sysDescription,
            imageUri: currentSession.imageUri,
            startedAtEpochMs: currentSession.startedAtEpochMs,
            graceRemainingSec: Math.max(0, Math.ceil((graceExpiresAtMs - nowMs) / 1000)),
            graceExpiresAtEpochMs: graceExpiresAtMs,
            syncedSecondsAgo: 0,
          },
        };
      }
    }

    return {
      session: null,
      base: createIdleTargetBase(target.name, target.presence.platform),
    };
  }

  const titleKey = getTitleKey(game);
  const withinGrace =
    currentSession !== null &&
    (currentSession.graceExpiresAtMs === null || nowMs < currentSession.graceExpiresAtMs);
  const preserveExisting =
    withinGrace &&
    currentSession.targetNsaId === target.nsaId &&
    currentSession.titleKey === titleKey;

  const startedAtEpochMs = preserveExisting ? currentSession.startedAtEpochMs : nowMs;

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
