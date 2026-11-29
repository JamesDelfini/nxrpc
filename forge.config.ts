import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { MakerZIP } from '@electron-forge/maker-zip';
import { VitePlugin } from '@electron-forge/plugin-vite';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ENTITLEMENTS_PATH = path.join(ROOT_DIR, 'entitlements.mac.plist');
const LOCAL_SIGNING_IDENTITY_PREFIXES = ['nxrpc Local', 'Apple Development', 'Developer ID Application'];

type PackagerConfig = NonNullable<ForgeConfig['packagerConfig']>;
type PackagerOsxSignConfig = Exclude<PackagerConfig['osxSign'], true | undefined>;

export interface MacPackagingSecurityConfig {
  osxSign?: PackagerOsxSignConfig;
  osxNotarize?: PackagerConfig['osxNotarize'];
}

function discoverMacCodeSigningIdentities(): string[] {
  if (process.platform !== 'darwin' || process.env.VITEST) {
    return [];
  }
  try {
    const output = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
      encoding: 'utf8',
      timeout: 2000,
    });
    const identities: string[] = [];
    for (const line of output.split('\n')) {
      const match = line.match(/"([^"]+)"/);
      if (match?.[1]) {
        identities.push(match[1]);
      }
    }
    return identities;
  } catch {
    return [];
  }
}

function resolveNotarizeCredentials(
  env: Record<string, string | undefined>,
): PackagerConfig['osxNotarize'] {
  const appleApiKey = env.APPLE_API_KEY?.trim();
  const appleApiKeyId = env.APPLE_API_KEY_ID?.trim();
  const appleApiIssuer = env.APPLE_API_ISSUER?.trim();
  if (appleApiKey && appleApiKeyId) {
    return {
      appleApiKey,
      appleApiKeyId,
      ...(appleApiIssuer ? { appleApiIssuer } : {}),
    };
  }

  const keychainProfile = env.APPLE_KEYCHAIN_PROFILE?.trim();
  const keychain = env.APPLE_KEYCHAIN?.trim();
  if (keychainProfile) {
    return {
      keychainProfile,
      ...(keychain ? { keychain } : {}),
    };
  }

  const appleId = env.APPLE_ID?.trim();
  const appleIdPassword = env.APPLE_PASSWORD?.trim();
  const teamId = env.APPLE_TEAM_ID?.trim();
  if (appleId && appleIdPassword && teamId) {
    return {
      appleId,
      appleIdPassword,
      teamId,
    };
  }

  return undefined;
}

/**
 * Resolves @electron/osx-sign and @electron/notarize options for local Keychain safeStorage ACL
 * stability first, falling back to ad-hoc Hardened Runtime signing when no cert is installed,
 * while enabling Apple Developer ID signing + notarytool hooks for public DMG/ZIP releases.
 */
export function resolveMacPackagingConfig(
  env: Record<string, string | undefined>,
  availableIdentities: string[] = discoverMacCodeSigningIdentities(),
  entitlementsPath: string = DEFAULT_ENTITLEMENTS_PATH,
): MacPackagingSecurityConfig {
  if (env.NXRPC_SKIP_SIGN === '1') {
    return {};
  }

  const explicitIdentity = env.APPLE_SIGNING_IDENTITY?.trim() || env.NXRPC_SIGNING_IDENTITY?.trim();
  const discoveredLocalIdentity =
    explicitIdentity ||
    LOCAL_SIGNING_IDENTITY_PREFIXES.map((prefix) =>
      availableIdentities.find((id) => id === prefix || id.startsWith(`${prefix}:`)),
    ).find((found): found is string => Boolean(found));

  const isAdHoc = !discoveredLocalIdentity || discoveredLocalIdentity === '-';
  const identity = isAdHoc ? '-' : discoveredLocalIdentity;
  const isSelfSignedLocal =
    isAdHoc || identity === 'nxrpc Local' || env.APPLE_SIGNING_TIMESTAMP === 'none';

  const osxSign: PackagerOsxSignConfig = {
    identity,
    identityValidation: !isAdHoc,
    continueOnError: false,
    optionsForFile: () => ({
      // macOS Hardened Runtime enforces Team ID library validation on Electron Framework.framework;
      // enable it for Apple-issued signing identities while keeping ad-hoc/self-signed local builds launchable.
      hardenedRuntime: !isSelfSignedLocal,
      entitlements: entitlementsPath,
      ...(isSelfSignedLocal ? { timestamp: 'none' } : {}),
    }),
  };

  const osxNotarize = isAdHoc ? undefined : resolveNotarizeCredentials(env);

  return {
    osxSign,
    ...(osxNotarize ? { osxNotarize } : {}),
  };
}

const macSecurity = resolveMacPackagingConfig(process.env);

const config: ForgeConfig = {
  packagerConfig: {
    name: 'nxrpc',
    executableName: 'nxrpc',
    appBundleId: 'dev.nxrpc.app',
    appCategoryType: 'public.app-category.utilities',
    asar: true,
    extendInfo: {
      LSUIElement: true,
    },
    ...macSecurity,
  },
  makers: [
    new MakerZIP({}, ['darwin']),
    new MakerDMG({
      format: 'ULFO',
    }),
  ],
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: 'src/main.ts',
          config: 'vite.main.config.ts',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.ts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.ts',
        },
      ],
    }),
  ],
};

export default config;
