import fs from 'node:fs/promises';
import path from 'node:path';
import type { FProviderKind, WatcherAccountSummary } from '../shared/types';
import type { HostSafeStorage } from './electronHost';

export const VAULT_FILENAME = 'auth-session.vault';

export interface PersistedAuthSession {
  sessionToken: string;
  coralAccessToken: string | null;
  coralTokenExpiresAtMs: number | null;
  activeFProvider: FProviderKind | null;
  watcherAccount: WatcherAccountSummary | null;
  nsoVersion?: string | null;
}

export type VaultLoadResult =
  | { status: 'empty' }
  | { status: 'loaded'; secrets: PersistedAuthSession }
  | { status: 'encryption_unavailable' }
  | { status: 'decryption_failed' };

/** Writes an encrypted payload atomically to disk with owner-only permissions. */
async function writeFileAtomically(filePath: string, data: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempPath, data, { mode: 0o600 });
  await fs.rename(tempPath, filePath);
}

function parsePersistedSession(jsonText: string): PersistedAuthSession | null {
  try {
    const parsed = JSON.parse(jsonText) as Partial<PersistedAuthSession>;
    if (!parsed || typeof parsed.sessionToken !== 'string' || parsed.sessionToken.length === 0) {
      return null;
    }
    return {
      sessionToken: parsed.sessionToken,
      coralAccessToken: typeof parsed.coralAccessToken === 'string' ? parsed.coralAccessToken : null,
      coralTokenExpiresAtMs:
        typeof parsed.coralTokenExpiresAtMs === 'number' && Number.isFinite(parsed.coralTokenExpiresAtMs)
          ? parsed.coralTokenExpiresAtMs
          : null,
      activeFProvider:
        parsed.activeFProvider === 'imink' ||
        parsed.activeFProvider === 'nxapi-znca-api' ||
        parsed.activeFProvider === 'custom'
          ? parsed.activeFProvider
          : null,
      watcherAccount:
        parsed.watcherAccount &&
        typeof parsed.watcherAccount.country === 'string' &&
        typeof parsed.watcherAccount.language === 'string'
          ? {
              country: parsed.watcherAccount.country,
              language: parsed.watcherAccount.language,
              displayName:
                typeof parsed.watcherAccount.displayName === 'string'
                  ? parsed.watcherAccount.displayName
                  : null,
            }
          : null,
      nsoVersion:
        typeof parsed.nsoVersion === 'string' && parsed.nsoVersion.length > 0
          ? parsed.nsoVersion
          : null,
    };
  } catch {
    return null;
  }
}

/**
 * Manages encrypted persistence of Watcher Account Auth Session credentials using
 * Electron's async safeStorage API exclusively (zero plaintext fallback).
 */
export class TokenVault {
  private readonly vaultPath: string;
  private readonly safeStorage: HostSafeStorage;

  constructor(dataDir: string, safeStorage: HostSafeStorage) {
    this.vaultPath = path.join(dataDir, VAULT_FILENAME);
    this.safeStorage = safeStorage;
  }

  async isEncryptionAvailable(): Promise<boolean> {
    return this.safeStorage.isAsyncEncryptionAvailable();
  }

  async load(): Promise<VaultLoadResult> {
    if (!(await this.safeStorage.isAsyncEncryptionAvailable())) {
      return { status: 'encryption_unavailable' };
    }

    let encrypted: Buffer;
    try {
      encrypted = await fs.readFile(this.vaultPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { status: 'empty' };
      }
      return { status: 'decryption_failed' };
    }

    let decrypted: { result: string; shouldReEncrypt: boolean };
    try {
      decrypted = await this.safeStorage.decryptStringAsync(encrypted);
    } catch {
      return { status: 'decryption_failed' };
    }

    const secrets = parsePersistedSession(decrypted.result);
    if (!secrets) {
      return { status: 'decryption_failed' };
    }

    if (decrypted.shouldReEncrypt) {
      const reEncrypted = await this.safeStorage.encryptStringAsync(decrypted.result);
      await writeFileAtomically(this.vaultPath, reEncrypted);
    }

    return { status: 'loaded', secrets };
  }

  async save(secrets: PersistedAuthSession): Promise<void> {
    if (!(await this.safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error('Async Keychain encryption is unavailable; refusing plaintext storage.');
    }
    const encrypted = await this.safeStorage.encryptStringAsync(JSON.stringify(secrets));
    await writeFileAtomically(this.vaultPath, encrypted);
  }

  async clear(): Promise<void> {
    await fs.rm(this.vaultPath, { force: true });
  }
}
