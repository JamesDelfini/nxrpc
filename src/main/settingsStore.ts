import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeCustomFProviderUrl } from './nintendoAuth';

const SETTINGS_FILENAME = 'settings.json';

export interface PersistedAppConfig {
  fProviderCustomUrl: string | null;
  targetNsaId: string | null;
}

function asNonEmptyStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Persists non-secret application preferences (custom f-provider URL override and Target Profile nsaId).
 * Never stores credentials, friend profile details, or playtime metadata.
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
      };
    } catch {
      return { fProviderCustomUrl: null, targetNsaId: null };
    }
  }

  async save(config: PersistedAppConfig): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(
      tempPath,
      JSON.stringify(
        {
          fProviderCustomUrl: config.fProviderCustomUrl,
          targetNsaId: config.targetNsaId,
        },
        null,
        2,
      ),
      'utf8',
    );
    await fs.rename(tempPath, this.filePath);
  }

  async update(patch: Partial<PersistedAppConfig>): Promise<PersistedAppConfig> {
    const current = await this.load();
    const next: PersistedAppConfig = {
      fProviderCustomUrl:
        patch.fProviderCustomUrl !== undefined ? patch.fProviderCustomUrl : current.fProviderCustomUrl,
      targetNsaId:
        patch.targetNsaId !== undefined ? asNonEmptyStringOrNull(patch.targetNsaId) : current.targetNsaId,
    };
    await this.save(next);
    return next;
  }
}
