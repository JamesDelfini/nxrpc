import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeCustomFProviderUrl } from './nintendoAuth';

const SETTINGS_FILENAME = 'settings.json';

export interface PersistedAppConfig {
  fProviderCustomUrl: string | null;
}

/**
 * Persists non-secret application preferences (such as custom f-provider URL override).
 * Never stores credentials or playtime metadata.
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
      };
    } catch {
      return { fProviderCustomUrl: null };
    }
  }

  async save(config: PersistedAppConfig): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(
      tempPath,
      JSON.stringify({ fProviderCustomUrl: config.fProviderCustomUrl }, null, 2),
      'utf8',
    );
    await fs.rename(tempPath, this.filePath);
  }
}
