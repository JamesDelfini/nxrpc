import type {
  ActivityToggleSettings,
  ConsolePlatform,
  PresencePreviewBaseFields,
  PresencePreviewState,
  PreviewMode,
} from '../shared/types';
import { toDiscordIpcActivityJson, type DiscordActivityInput } from './discordTransport';

export interface SanitizedBasePresence extends PresencePreviewBaseFields {
  baseMode: Exclude<PreviewMode, 'paused'>;
}

export function createIdleBasePresence(
  targetName = 'Target Profile',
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
  const payload = toDiscordIpcActivityJson(activity);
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
    graceRemainingSec: mode === 'grace' ? (base.graceRemainingSec ?? null) : null,
    graceExpiresAtEpochMs: mode === 'grace' ? (base.graceExpiresAtEpochMs ?? null) : null,
    syncedSecondsAgo: base.syncedSecondsAgo,
    syncedAtEpochMs: base.syncedAtEpochMs ?? null,
    outgoingDiscordPayload: buildOutgoingDiscordPayload(mode, base, settings),
  };
}
