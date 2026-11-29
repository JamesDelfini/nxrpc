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
}

function asNonEmptyStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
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
 * and Grace Period duration). Never stores credentials, friend profile details, or playtime metadata.
 */
export class SettingsStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, SETTINGS_FILENAME);
  }

  async load(): Promise<PersistedAppConfig> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedAppConfig>;
      return {
        fProviderCustomUrl: normalizeCustomFProviderUrl(parsed?.fProviderCustomUrl ?? null),
        targetNsaId: asNonEmptyStringOrNull(parsed?.targetNsaId),
        gracePeriodSec: normalizeGracePeriodSec(parsed?.gracePeriodSec),
      };
    } catch {
      return {
        fProviderCustomUrl: null,
        targetNsaId: null,
        gracePeriodSec: DEFAULT_GRACE_PERIOD_SEC,
      };
    }
  }

  async save(config: PersistedAppConfig): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const serialized: Record<string, unknown> = {
      fProviderCustomUrl: config.fProviderCustomUrl,
      targetNsaId: config.targetNsaId,
    };
    const gracePeriodSec = normalizeGracePeriodSec(config.gracePeriodSec);
    if (gracePeriodSec !== DEFAULT_GRACE_PERIOD_SEC) {
      serialized.gracePeriodSec = gracePeriodSec;
    }
    await fs.writeFile(tempPath, JSON.stringify(serialized, null, 2), 'utf8');
    await fs.rename(tempPath, this.filePath);
  }

  async update(patch: Partial<PersistedAppConfig>): Promise<PersistedAppConfig> {
    const current = await this.load();
    const next: PersistedAppConfig = {
      fProviderCustomUrl:
        patch.fProviderCustomUrl !== undefined ? patch.fProviderCustomUrl : current.fProviderCustomUrl,
      targetNsaId:
        patch.targetNsaId !== undefined ? asNonEmptyStringOrNull(patch.targetNsaId) : current.targetNsaId,
      gracePeriodSec:
        patch.gracePeriodSec !== undefined
          ? normalizeGracePeriodSec(patch.gracePeriodSec)
          : current.gracePeriodSec,
    };
    await this.save(next);
    return next;
  }
}
