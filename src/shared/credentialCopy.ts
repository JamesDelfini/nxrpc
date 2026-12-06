import type { AppPlatform } from './types';

const CREDENTIAL_STORE_LABELS = new Map<string, string>([
  ['win32', 'Windows credential'],
  ['darwin', 'macOS Keychain'],
]);

function getCredentialStoreLabel(platform: AppPlatform): string {
  return CREDENTIAL_STORE_LABELS.get(platform) ?? 'OS credential';
}

/** Returns the OS-accurate display name for Electron's async safeStorage credential encryption. */
export function getCredentialEncryptionName(platform: AppPlatform): string {
  return `${getCredentialStoreLabel(platform)} encryption`;
}

/** Returns the user-facing error message when async safeStorage encryption is unavailable. */
export function getEncryptionUnavailableMessage(platform: AppPlatform): string {
  return `${getCredentialEncryptionName(platform)} is unavailable. Refusing plaintext credential storage.`;
}

/** Returns the thrown Error message when TokenVault refuses plaintext storage. */
export function getEncryptionUnavailableError(platform: AppPlatform): string {
  return `${getCredentialEncryptionName(platform)} is unavailable; refusing plaintext storage.`;
}

/** Returns the concise popover banner copy when async safeStorage encryption is unavailable. */
export function getEncryptionUnavailableBanner(platform: AppPlatform): string {
  return `${getCredentialEncryptionName(platform)} unavailable`;
}

/** Returns the OS-accurate error message when decrypting a stored Auth Session fails. */
export function getCredentialDecryptionFailedMessage(platform: AppPlatform): string {
  return `${getCredentialStoreLabel(platform)} decryption failed for the stored Auth Session.`;
}
