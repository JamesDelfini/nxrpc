import fs from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile';
import { normalizeCustomFProviderUrl } from './nintendoAuth';

const SETTINGS_FILENAME = 'settings.json';
export const DEFAULT_GRACE_PERIOD_SEC = 180;
export const MAX_GRACE_PERIOD_SEC = 3600;

export interface PersistedAppConfig {
  fProviderCustomUrl: string | null;
  nxapiAuthClientId?: string | null;
  zncaConsentAccepted?: boolean;
  targetNsaId: string | null;
  gracePeriodSec: number;
  discordSwitchClientId?: string | null;
  discordSwitch2ClientId?: string | null;
  showInDock?: boolean;
  launchAtLogin?: boolean;
  showSysDescription?: boolean;
  showGithubButton?: boolean;
}

function asNonEmptyStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asBooleanOrDefault(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function safeNormalizeCustomFProviderUrl(value: unknown): string | null {
  try {
    return normalizeCustomFProviderUrl(typeof value === 'string' ? value : null);
  } catch {
    return null;
  }
}

/** Validates and normalizes an optional custom Discord Application Client ID override. */
export function normalizeDiscordClientId(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/** Validates and normalizes an optional nxapi-auth OAuth 2.0 Client ID. */
export function normalizeNxapiAuthClientId(value: unknown): string | null {
  return normalizeDiscordClientId(value);
}

/** Validates and clamps configurable Grace Period duration in seconds (0..3600, default 180). */
export function normalizeGracePeriodSec(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(MAX_GRACE_PERIOD_SEC, Math.max(0, Math.round(value)));
  }
  return DEFAULT_GRACE_PERIOD_SEC;
}

/**
 * Persists non-secret application preferences (custom f-provider URL override, Target Profile nsaId,
 * Grace Period duration, custom Discord Client ID, Dock visibility, Launch at Login, and activity
 * display flags). Never stores credentials, friend profile details, or playtime metadata.
 */
export class SettingsStore {
  private readonly filePath: string;
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, SETTINGS_FILENAME);
  }

  async load(): Promise<PersistedAppConfig> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedAppConfig> & {
        discordClientId?: unknown;
      };
      const legacyDiscordClientId = normalizeDiscordClientId(parsed?.discordClientId);
      const parsedSwitchId = normalizeDiscordClientId(parsed?.discordSwitchClientId);
      const parsedSwitch2Id = normalizeDiscordClientId(parsed?.discordSwitch2ClientId);
      return {
        fProviderCustomUrl: safeNormalizeCustomFProviderUrl(parsed?.fProviderCustomUrl ?? null),
        nxapiAuthClientId: normalizeNxapiAuthClientId(parsed?.nxapiAuthClientId),
        zncaConsentAccepted: asBooleanOrDefault(parsed?.zncaConsentAccepted, false),
        targetNsaId: asNonEmptyStringOrNull(parsed?.targetNsaId),
        gracePeriodSec: normalizeGracePeriodSec(parsed?.gracePeriodSec),
        discordSwitchClientId: parsedSwitchId ?? (!parsedSwitch2Id ? legacyDiscordClientId : null),
        discordSwitch2ClientId: parsedSwitch2Id,
        showInDock: asBooleanOrDefault(parsed?.showInDock, false),
        launchAtLogin: asBooleanOrDefault(parsed?.launchAtLogin, false),
        showSysDescription: asBooleanOrDefault(parsed?.showSysDescription, true),
        showGithubButton: asBooleanOrDefault(parsed?.showGithubButton, true),
      };
    } catch {
      return {
        fProviderCustomUrl: null,
        nxapiAuthClientId: null,
        zncaConsentAccepted: false,
        targetNsaId: null,
        gracePeriodSec: DEFAULT_GRACE_PERIOD_SEC,
        discordSwitchClientId: null,
        discordSwitch2ClientId: null,
        showInDock: false,
        launchAtLogin: false,
        showSysDescription: true,
        showGithubButton: true,
      };
    }
  }

  async save(config: PersistedAppConfig): Promise<void> {
    const serialized: Record<string, unknown> = {
      fProviderCustomUrl: config.fProviderCustomUrl,
      targetNsaId: config.targetNsaId,
    };
    const nxapiAuthClientId = normalizeNxapiAuthClientId(config.nxapiAuthClientId);
    if (nxapiAuthClientId !== null) {
      serialized.nxapiAuthClientId = nxapiAuthClientId;
    }
    if (config.zncaConsentAccepted === true) {
      serialized.zncaConsentAccepted = true;
    }
    const gracePeriodSec = normalizeGracePeriodSec(config.gracePeriodSec);
    if (gracePeriodSec !== DEFAULT_GRACE_PERIOD_SEC) {
      serialized.gracePeriodSec = gracePeriodSec;
    }
    const discordSwitchClientId = normalizeDiscordClientId(config.discordSwitchClientId);
    if (discordSwitchClientId !== null) {
      serialized.discordSwitchClientId = discordSwitchClientId;
    }
    const discordSwitch2ClientId = normalizeDiscordClientId(config.discordSwitch2ClientId);
    if (discordSwitch2ClientId !== null) {
      serialized.discordSwitch2ClientId = discordSwitch2ClientId;
    }
    if (config.showInDock === true) {
      serialized.showInDock = true;
    }
    if (config.launchAtLogin === true) {
      serialized.launchAtLogin = true;
    }
    if (config.showSysDescription === false) {
      serialized.showSysDescription = false;
    }
    if (config.showGithubButton === false) {
      serialized.showGithubButton = false;
    }
    await writeFileAtomic(this.filePath, JSON.stringify(serialized, null, 2));
  }

  update(patch: Partial<PersistedAppConfig>): Promise<PersistedAppConfig> {
    const run = this.writeQueue.then(async () => {
      const current = await this.load();
      const next: PersistedAppConfig = {
        fProviderCustomUrl:
          patch.fProviderCustomUrl !== undefined
            ? patch.fProviderCustomUrl
            : current.fProviderCustomUrl,
        nxapiAuthClientId:
          patch.nxapiAuthClientId !== undefined
            ? normalizeNxapiAuthClientId(patch.nxapiAuthClientId)
            : (current.nxapiAuthClientId ?? null),
        zncaConsentAccepted:
          patch.zncaConsentAccepted !== undefined
            ? Boolean(patch.zncaConsentAccepted)
            : Boolean(current.zncaConsentAccepted),
        targetNsaId:
          patch.targetNsaId !== undefined ? asNonEmptyStringOrNull(patch.targetNsaId) : current.targetNsaId,
        gracePeriodSec:
          patch.gracePeriodSec !== undefined
            ? normalizeGracePeriodSec(patch.gracePeriodSec)
            : current.gracePeriodSec,
        discordSwitchClientId:
          patch.discordSwitchClientId !== undefined
            ? normalizeDiscordClientId(patch.discordSwitchClientId)
            : (current.discordSwitchClientId ?? null),
        discordSwitch2ClientId:
          patch.discordSwitch2ClientId !== undefined
            ? normalizeDiscordClientId(patch.discordSwitch2ClientId)
            : (current.discordSwitch2ClientId ?? null),
        showInDock:
          patch.showInDock !== undefined ? Boolean(patch.showInDock) : Boolean(current.showInDock),
        launchAtLogin:
          patch.launchAtLogin !== undefined
            ? Boolean(patch.launchAtLogin)
            : Boolean(current.launchAtLogin),
        showSysDescription:
          patch.showSysDescription !== undefined
            ? Boolean(patch.showSysDescription)
            : (current.showSysDescription ?? true),
        showGithubButton:
          patch.showGithubButton !== undefined
            ? Boolean(patch.showGithubButton)
            : (current.showGithubButton ?? true),
      };
      await this.save(next);
      return next;
    });
    this.writeQueue = run.catch(() => {});
    return run;
  }
}
