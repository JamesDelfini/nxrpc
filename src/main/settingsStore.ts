import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeCustomFProviderUrl } from './nintendoAuth';

const SETTINGS_FILENAME = 'settings.json';
export const DEFAULT_GRACE_PERIOD_SEC = 180;
export const MAX_GRACE_PERIOD_SEC = 3600;

export interface PersistedAppConfig {
  fProviderCustomUrl: string | null;
  targetNsaId: string | null;
  gracePeriodSec: number;
  discordClientId?: string | null;
  showInDock?: boolean;
  launchAtLogin?: boolean;
  showSysDescription?: boolean;
  showConsoleBadge?: boolean;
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
  private writeSeq = 0;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, SETTINGS_FILENAME);
  }

  async load(): Promise<PersistedAppConfig> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedAppConfig>;
      return {
        fProviderCustomUrl: safeNormalizeCustomFProviderUrl(parsed?.fProviderCustomUrl ?? null),
        targetNsaId: asNonEmptyStringOrNull(parsed?.targetNsaId),
        gracePeriodSec: normalizeGracePeriodSec(parsed?.gracePeriodSec),
        discordClientId: normalizeDiscordClientId(parsed?.discordClientId),
        showInDock: asBooleanOrDefault(parsed?.showInDock, false),
        launchAtLogin: asBooleanOrDefault(parsed?.launchAtLogin, false),
        showSysDescription: asBooleanOrDefault(parsed?.showSysDescription, true),
        showConsoleBadge: asBooleanOrDefault(parsed?.showConsoleBadge, true),
      };
    } catch {
      return {
        fProviderCustomUrl: null,
        targetNsaId: null,
        gracePeriodSec: DEFAULT_GRACE_PERIOD_SEC,
        discordClientId: null,
        showInDock: false,
        launchAtLogin: false,
        showSysDescription: true,
        showConsoleBadge: true,
      };
    }
  }

  async save(config: PersistedAppConfig): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    this.writeSeq += 1;
    const tempPath = `${this.filePath}.${process.pid}.${this.writeSeq}.tmp`;
    const serialized: Record<string, unknown> = {
      fProviderCustomUrl: config.fProviderCustomUrl,
      targetNsaId: config.targetNsaId,
    };
    const gracePeriodSec = normalizeGracePeriodSec(config.gracePeriodSec);
    if (gracePeriodSec !== DEFAULT_GRACE_PERIOD_SEC) {
      serialized.gracePeriodSec = gracePeriodSec;
    }
    const discordClientId = normalizeDiscordClientId(config.discordClientId);
    if (discordClientId !== null) {
      serialized.discordClientId = discordClientId;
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
    if (config.showConsoleBadge === false) {
      serialized.showConsoleBadge = false;
    }
    await fs.writeFile(tempPath, JSON.stringify(serialized, null, 2), 'utf8');
    await fs.rename(tempPath, this.filePath);
  }

  update(patch: Partial<PersistedAppConfig>): Promise<PersistedAppConfig> {
    const run = this.writeQueue.then(async () => {
      const current = await this.load();
      const next: PersistedAppConfig = {
        fProviderCustomUrl:
          patch.fProviderCustomUrl !== undefined
            ? patch.fProviderCustomUrl
            : current.fProviderCustomUrl,
        targetNsaId:
          patch.targetNsaId !== undefined ? asNonEmptyStringOrNull(patch.targetNsaId) : current.targetNsaId,
        gracePeriodSec:
          patch.gracePeriodSec !== undefined
            ? normalizeGracePeriodSec(patch.gracePeriodSec)
            : current.gracePeriodSec,
        discordClientId:
          patch.discordClientId !== undefined
            ? normalizeDiscordClientId(patch.discordClientId)
            : (current.discordClientId ?? null),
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
        showConsoleBadge:
          patch.showConsoleBadge !== undefined
            ? Boolean(patch.showConsoleBadge)
            : (current.showConsoleBadge ?? true),
      };
      await this.save(next);
      return next;
    });
    this.writeQueue = run.catch(() => {});
    return run;
  }
}
