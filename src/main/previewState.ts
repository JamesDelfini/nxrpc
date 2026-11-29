import type {
  ActivityToggleSettings,
  ConsolePlatform,
  PresencePreviewState,
  PreviewMode,
} from '../shared/types';

export interface SanitizedBasePresence {
  baseMode: Exclude<PreviewMode, 'paused'>;
  targetName: string;
  platform: ConsolePlatform | null;
  gameName: string | null;
  sysDescription: string | null;
  imageUri: string | null;
  startedAtEpochMs: number | null;
  graceRemainingSec: number | null;
  syncedSecondsAgo: number;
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

function resolveLargeImage(imageUri: string | null, platform: ConsolePlatform | null): string {
  if (imageUri && imageUri.startsWith('https://') && imageUri.length <= 256) {
    return imageUri;
  }
  return platform === 'Switch 2' ? 'switch2_default' : 'switch_default';
}

export function buildOutgoingDiscordPayload(
  mode: PreviewMode,
  base: SanitizedBasePresence,
  settings: ActivityToggleSettings,
): Record<string, unknown> | null {
  if (!settings.publishRpc || mode === 'paused' || mode === 'idle' || !base.gameName) {
    return null;
  }

  const payload: Record<string, unknown> = {
    details: base.gameName,
    large_image: resolveLargeImage(base.imageUri, base.platform),
    large_text: base.gameName,
    status_display_type: 'Details',
  };

  if (settings.showSysDescription && base.sysDescription) {
    payload.state = base.sysDescription;
  }

  if (settings.showConsoleBadge && base.platform) {
    payload.small_image = base.platform === 'Switch 2' ? 'badge_switch_2' : 'badge_switch';
    payload.small_text = `Nintendo ${base.platform}`;
  }

  if (base.startedAtEpochMs != null) {
    payload.timestamps = { start: Math.floor(base.startedAtEpochMs / 1000) };
  }

  if (mode === 'discord_offline') {
    return { queuedForDiscordReconnect: payload };
  }

  return payload;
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
    syncedSecondsAgo: base.syncedSecondsAgo,
    outgoingDiscordPayload: buildOutgoingDiscordPayload(mode, base, settings),
  };
}
