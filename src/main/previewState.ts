import type {
  ActivityToggleSettings,
  ConsolePlatform,
  PresencePreviewState,
  PreviewMode,
} from '../shared/types';
import type { DiscordActivityInput } from './discordTransport';

export interface SanitizedBasePresence {
  baseMode: Exclude<PreviewMode, 'paused'>;
  targetName: string;
  platform: ConsolePlatform | null;
  gameName: string | null;
  sysDescription: string | null;
  imageUri: string | null;
  startedAtEpochMs: number | null;
  graceRemainingSec: number | null;
  graceExpiresAtEpochMs?: number | null;
  syncedSecondsAgo: number;
  syncedAtEpochMs?: number | null;
}

const VALID_MODES = new Set<PreviewMode>(['live', 'grace', 'discord_offline', 'paused', 'idle']);

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asPlatform(value: unknown): ConsolePlatform | null {
  return value === 'Switch' || value === 'Switch 2' ? value : null;
}

export function createDefaultBasePresence(nowMs: number): SanitizedBasePresence {
  return {
    baseMode: 'live',
    targetName: 'Main Switch',
    platform: 'Switch 2',
    gameName: 'Mario Kart World',
    sysDescription: 'Online Knockout Tour · 24 Players',
    imageUri: null,
    startedAtEpochMs: nowMs - 5048 * 1000,
    graceRemainingSec: null,
    syncedSecondsAgo: 8,
  };
}

/**
 * Strips disallowed fields (notably `totalPlayTime` and `firstPlayedAt`) at the Main boundary
 * by projecting strictly onto an allowlisted presence record.
 */
export function sanitizeRawPresence(
  raw: Record<string, unknown>,
  nowMs: number,
): { base: SanitizedBasePresence; initialPaused: boolean } {
  const rawMode = typeof raw.mode === 'string' && VALID_MODES.has(raw.mode as PreviewMode)
    ? (raw.mode as PreviewMode)
    : 'live';
  const initialPaused = rawMode === 'paused';
  const baseMode: Exclude<PreviewMode, 'paused'> = rawMode === 'paused' ? 'live' : rawMode;

  const targetName = typeof raw.targetName === 'string' && raw.targetName.length > 0
    ? raw.targetName
    : 'Target Profile';

  return {
    initialPaused,
    base: {
      baseMode,
      targetName,
      platform: asPlatform(raw.platform),
      gameName: baseMode === 'idle' ? null : asStringOrNull(raw.gameName),
      sysDescription: baseMode === 'idle' ? null : asStringOrNull(raw.sysDescription),
      imageUri: baseMode === 'idle' ? null : asStringOrNull(raw.imageUri),
      startedAtEpochMs: baseMode === 'idle' ? null : asNumberOrNull(raw.startedAtEpochMs) ?? nowMs,
      graceRemainingSec: baseMode === 'grace' ? asNumberOrNull(raw.graceRemainingSec) ?? 138 : null,
      syncedSecondsAgo: Math.max(0, Math.floor(asNumberOrNull(raw.syncedSecondsAgo) ?? 0)),
    },
  };
}

export function resolveLargeImage(imageUri: string | null, platform: ConsolePlatform | null): string {
  if (imageUri && imageUri.startsWith('https://') && imageUri.length <= 256) {
    try {
      const parsed = new URL(imageUri);
      if (parsed.protocol === 'https:') {
        return imageUri;
      }
    } catch {
      // Invalid URL falls back to bundled default asset key.
    }
  }
  return platform === 'Switch 2' ? 'switch2_default' : 'switch_default';
}

/** Builds a sanitized Discord IPC activity input object from sanitized presence and user toggles. */
export function buildDiscordActivityInput(
  base: SanitizedBasePresence,
  settings: ActivityToggleSettings,
): DiscordActivityInput | null {
  if (!settings.publishRpc || base.baseMode === 'idle' || !base.gameName) {
    return null;
  }

  const activity: DiscordActivityInput = {
    details: base.gameName,
    largeImageKey: resolveLargeImage(base.imageUri, base.platform),
    largeImageText: base.gameName,
  };

  if (settings.showSysDescription && base.sysDescription && base.sysDescription.trim().length > 0) {
    activity.state = base.sysDescription;
  }

  if (settings.showConsoleBadge && base.platform) {
    activity.smallImageKey = base.platform === 'Switch 2' ? 'badge_switch_2' : 'badge_switch';
    activity.smallImageText = `Nintendo ${base.platform}`;
  }

  if (base.startedAtEpochMs != null) {
    activity.startTimestampSec = Math.floor(base.startedAtEpochMs / 1000);
  }

  return activity;
}

export function buildOutgoingDiscordPayload(
  mode: PreviewMode,
  base: SanitizedBasePresence,
  settings: ActivityToggleSettings,
): Record<string, unknown> | null {
  if (mode === 'paused' || mode === 'idle') {
    return null;
  }
  const activity = buildDiscordActivityInput(base, settings);
  if (!activity) {
    return null;
  }

  const payload: Record<string, unknown> = {
    details: activity.details,
    large_image: activity.largeImageKey,
    large_text: activity.largeImageText,
    status_display_type: 'Details',
  };

  if (activity.state) {
    payload.state = activity.state;
  }

  if (activity.smallImageKey && activity.smallImageText) {
    payload.small_image = activity.smallImageKey;
    payload.small_text = activity.smallImageText;
  }

  if (activity.startTimestampSec != null) {
    payload.timestamps = { start: activity.startTimestampSec };
  }

  return mode === 'discord_offline' ? { queuedForDiscordReconnect: payload } : payload;
}

export function toPresencePreviewState(
  base: SanitizedBasePresence,
  settings: ActivityToggleSettings,
): PresencePreviewState {
  const mode: PreviewMode = !settings.publishRpc ? 'paused' : base.baseMode;
  const isIdle = mode === 'idle' || !base.gameName;

  return {
    mode,
    targetName: base.targetName,
    platform: base.platform,
    gameName: isIdle ? null : base.gameName,
    sysDescription: isIdle ? null : base.sysDescription,
    imageUri: isIdle ? null : base.imageUri,
    startedAtEpochMs: isIdle ? null : base.startedAtEpochMs,
    graceRemainingSec: mode === 'grace' ? (base.graceRemainingSec ?? 138) : null,
    graceExpiresAtEpochMs: mode === 'grace' ? (base.graceExpiresAtEpochMs ?? null) : null,
    syncedSecondsAgo: base.syncedSecondsAgo,
    syncedAtEpochMs: base.syncedAtEpochMs ?? null,
    outgoingDiscordPayload: buildOutgoingDiscordPayload(mode, base, settings),
  };
}
