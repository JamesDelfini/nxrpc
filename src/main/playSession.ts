import type { SanitizedFriendEntry, SanitizedFriendGame } from '../shared/types';
import type { SanitizedBasePresence } from './previewState';

export interface ActivePlaySession {
  targetNsaId: string;
  titleKey: string;
  gameName: string;
  startedAtEpochMs: number;
  lastSeenPlayingAtMs: number;
}

/** Canonical title identifier across polls (`shopUri || name`). */
export function getTitleKey(game: SanitizedFriendGame): string {
  return game.shopUri ?? game.name;
}

export interface TargetPresenceEvaluation {
  session: ActivePlaySession | null;
  base: SanitizedBasePresence;
}

/**
 * Evaluates a sanitized Target Profile friend entry against the current Play Session,
 * returning the updated Play Session and sanitized base presence state.
 */
export function evaluateTargetPresence(
  target: SanitizedFriendEntry | null,
  currentSession: ActivePlaySession | null,
  nowMs: number,
  discordConnected: boolean,
): TargetPresenceEvaluation {
  const game = target?.presence.state === 'PLAYING' ? target.presence.game : null;
  if (!target || !game) {
    return {
      session: null,
      base: {
        baseMode: 'idle',
        targetName: target?.name ?? 'Target Profile',
        platform: target?.presence.platform ?? null,
        gameName: null,
        sysDescription: null,
        imageUri: null,
        startedAtEpochMs: null,
        graceRemainingSec: null,
        syncedSecondsAgo: 0,
      },
    };
  }

  const titleKey = getTitleKey(game);
  const preserveExisting =
    currentSession !== null &&
    currentSession.targetNsaId === target.nsaId &&
    currentSession.titleKey === titleKey;

  const startedAtEpochMs = preserveExisting ? currentSession.startedAtEpochMs : nowMs;

  return {
    session: {
      targetNsaId: target.nsaId,
      titleKey,
      gameName: game.name,
      startedAtEpochMs,
      lastSeenPlayingAtMs: nowMs,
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
      syncedSecondsAgo: 0,
    },
  };
}
