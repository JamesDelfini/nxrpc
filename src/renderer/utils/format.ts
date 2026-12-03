import type { PresencePreviewState, SanitizedFriendEntry } from '../../shared/types';
import { getActivePresenceGame } from '../../shared/presence';

/** Formats a sanitized Presence Snapshot summary without exposing playtime metadata. */
export function formatSanitizedPresence(
  entry: SanitizedFriendEntry,
  options: { includeGameName?: boolean } = {},
): string {
  const { includeGameName = true } = options;
  const { state, game, platform } = entry.presence;
  const activeGame = getActivePresenceGame(state, game);
  if (activeGame) {
    const base = includeGameName ? `Playing ${activeGame.name}` : 'Playing';
    return platform ? `${base} · ${platform}` : base;
  }
  switch (state) {
    case 'ONLINE':
      return platform ? `Online · ${platform}` : 'Online';
    case 'INACTIVE':
      return 'Inactive';
    case 'OFFLINE':
      return 'Offline';
    default:
      return 'Online';
  }
}

export function formatDuration(totalSec: number): string {
  const safeSec = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safeSec / 3600);
  const mins = Math.floor((safeSec % 3600) / 60);
  const secs = safeSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export interface PreviewPresentation {
  dotClass: 'live' | 'grace' | 'warning' | 'paused' | 'idle';
  badgeText: string;
  badgeClass: 'live' | 'grace' | 'warning' | '';
  presenceLabel: string;
  dimmed: boolean;
}

export function getSyncedSecondsAgo(preview: PresencePreviewState, nowMs: number): number {
  if (preview.syncedAtEpochMs != null) {
    return Math.max(0, Math.floor((nowMs - preview.syncedAtEpochMs) / 1000));
  }
  return preview.syncedSecondsAgo;
}

export function getGraceRemainingSec(preview: PresencePreviewState, nowMs?: number): number {
  if (preview.graceExpiresAtEpochMs != null && nowMs != null) {
    return Math.max(0, Math.ceil((preview.graceExpiresAtEpochMs - nowMs) / 1000));
  }
  return preview.graceRemainingSec ?? 0;
}

export function getPreviewPresentation(preview: PresencePreviewState, nowMs?: number): PreviewPresentation {
  switch (preview.mode) {
    case 'live':
      return {
        dotClass: 'live',
        badgeText: 'Live on Discord',
        badgeClass: 'live',
        presenceLabel: 'Live on Discord',
        dimmed: false,
      };
    case 'grace': {
      const rem = getGraceRemainingSec(preview, nowMs);
      return {
        dotClass: 'grace',
        badgeText: `Grace · ${formatDuration(rem)}`,
        badgeClass: 'grace',
        presenceLabel: `Grace Period · ${formatDuration(rem)} left`,
        dimmed: false,
      };
    }
    case 'discord_offline':
      return {
        dotClass: 'warning',
        badgeText: 'Discord Offline',
        badgeClass: 'warning',
        presenceLabel: 'Discord Offline · Retrying IPC',
        dimmed: false,
      };
    case 'paused':
      return {
        dotClass: 'paused',
        badgeText: 'Paused',
        badgeClass: '',
        presenceLabel: 'RPC Paused',
        dimmed: true,
      };
    case 'idle':
      return {
        dotClass: 'idle',
        badgeText: 'Idle',
        badgeClass: '',
        presenceLabel: `Idle · ${preview.targetName} Online`,
        dimmed: true,
      };
  }
}
