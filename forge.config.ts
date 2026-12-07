import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerDMG as BaseMakerDMG } from '@electron-forge/maker-dmg';
import { MakerZIP } from '@electron-forge/maker-zip';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { MakerInnoSetup } from './src/packaging/makerInnoSetup';

const execFileAsync = promisify(execFile);

function isMissingAppDmgError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const nodeErr = err as NodeJS.ErrnoException;
  return (
    (nodeErr.code === 'MODULE_NOT_FOUND' || nodeErr.code === 'ERR_MODULE_NOT_FOUND') &&
    err.message.includes('appdmg')
  );
}

/**
 * Wraps @electron-forge/maker-dmg with a native macOS `hdiutil` fallback when the optional
 * `appdmg` native dependency cannot compile on newer Node versions.
 */
class MakerDMG extends BaseMakerDMG {
  override async make(opts: Parameters<BaseMakerDMG['make']>[0]): Promise<string[]> {
    try {
      return await super.make(opts);
    } catch (err) {
      if (process.platform !== 'darwin' || !isMissingAppDmgError(err)) {
        throw err;
      }

      const { dir, makeDir, appName, packageJSON, targetArch } = opts;
      const dmgDir = path.resolve(makeDir, 'dmg', targetArch);
      const outPath = this.config.name
        ? path.resolve(dmgDir, `${this.config.name}.dmg`)
        : path.resolve(dmgDir, `${appName}-${packageJSON.version}-${targetArch}.dmg`);
      const appPath = path.resolve(dir, `${appName}.app`);
      const format = this.config.format || 'ULFO';
      const volName = this.config.title || this.config.name || appName;

      await this.ensureFile(outPath);
      const stageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nxrpc-dmg-'));
      try {
        await execFileAsync('ditto', [appPath, path.join(stageDir, `${appName}.app`)]);
        await fs.symlink('/Applications', path.join(stageDir, 'Applications'));
        await execFileAsync('hdiutil', [
          'create',
          '-volname',
          volName,
          '-srcfolder',
          stageDir,
          '-ov',
          '-format',
          format,
          outPath,
        ]);
      } finally {
        await fs.rm(stageDir, { recursive: true, force: true });
      }
      return [outPath];
    }
  }
}

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ENTITLEMENTS_PATH = path.join(ROOT_DIR, 'entitlements.mac.plist');
const APP_ICON_BASE_PATH = path.join(ROOT_DIR, 'assets', 'icons', 'nxrpc');
const WINDOWS_ICON_PATH = `${APP_ICON_BASE_PATH}.ico`;
const LOCAL_SIGNING_IDENTITY_PREFIXES = ['nxrpc Local', 'Apple Development', 'Developer ID Application'];

type PackagerConfig = NonNullable<ForgeConfig['packagerConfig']>;
type PackagerOsxSignConfig = Exclude<PackagerConfig['osxSign'], true | undefined>;
type PackagerWindowsSignConfig = Exclude<PackagerConfig['windowsSign'], true | undefined>;

export interface MacPackagingSecurityConfig {
  osxSign?: PackagerOsxSignConfig;
  osxNotarize?: PackagerConfig['osxNotarize'];
}

export interface WindowsPackagingSecurityConfig {
  windowsSign?: PackagerWindowsSignConfig;
  innoSignToolCommand?: string;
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

function quoteInnoSignToolToken(value: string): string {
  const unquoted = value.replace(/^"+|"+$/g, '');
  return `$q${unquoted}$q`;
}

/**
 * Resolves the Electron Forge target platform from CLI flags (`--platform` / `-p`),
 * falling back to the host OS platform when no cross-platform target is specified.
 */
export function resolveTargetPlatform(
  argv: string[] = process.argv,
  hostPlatform: NodeJS.Platform = process.platform,
): NodeJS.Platform {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--platform' || arg === '-p') {
      const next = argv[i + 1]?.trim();
      if (next) return next as NodeJS.Platform;
    } else if (arg?.startsWith('--platform=')) {
      const value = arg.slice('--platform='.length).trim();
      if (value) return value as NodeJS.Platform;
    }
  }
  return hostPlatform;
}

/**
 * Returns platform-specific `extraResource` entries so Windows builds bundle `nxrpc.ico`
 * without shipping an unused `.ico` inside macOS `.app` bundles.
 */
export function resolvePackagerExtraResources(
  platform: NodeJS.Platform = process.platform,
): string[] | undefined {
  return platform === 'win32' ? [WINDOWS_ICON_PATH] : undefined;
}

/**
 * Resolves optional Windows Authenticode signing configuration for both `@electron/windows-sign`
 * (packaged `.exe`) and Inno Setup `SignTool` (`nxrpc-<version>-<arch>-setup.exe`), defaulting
 * cleanly to unsigned builds when no signing environment variables are supplied.
 */
export function resolveWindowsPackagingConfig(
  env: Record<string, string | undefined>,
): WindowsPackagingSecurityConfig {
  if (env.NXRPC_SKIP_SIGN === '1') {
    return {};
  }

  const certificateFile =
    env.WINDOWS_CERTIFICATE_FILE?.trim() || env.WINDOWS_CERT_FILE?.trim();
  const certificatePassword =
    env.WINDOWS_CERTIFICATE_PASSWORD?.trim() || env.WINDOWS_CERT_PASSWORD?.trim();
  const timestampServer = env.WINDOWS_TIMESTAMP_SERVER?.trim();
  const signToolPath = env.WINDOWS_SIGNTOOL_PATH?.trim();
  const explicitSignCommand = env.WINDOWS_SIGN_COMMAND?.trim();

  let windowsSign: PackagerWindowsSignConfig | undefined;
  if (certificateFile) {
    windowsSign = {
      certificateFile,
      ...(certificatePassword ? { certificatePassword } : {}),
      ...(timestampServer ? { timestampServer } : {}),
      ...(signToolPath ? { signToolPath } : {}),
    };
  }

  let innoSignToolCommand = explicitSignCommand;
  if (!innoSignToolCommand && certificateFile) {
    const signTool = quoteInnoSignToolToken(signToolPath || 'signtool.exe');
    const tsUrl = timestampServer || 'http://timestamp.digicert.com';
    const passwordPart = certificatePassword ? ` /p ${quoteInnoSignToolToken(certificatePassword)}` : '';
    innoSignToolCommand = `${signTool} sign /fd sha256 /tr ${tsUrl} /td sha256 /f ${quoteInnoSignToolToken(certificateFile)}${passwordPart} $f`;
  }

  return {
    ...(windowsSign ? { windowsSign } : {}),
    ...(innoSignToolCommand ? { innoSignToolCommand } : {}),
  };
}

const macSecurity = resolveMacPackagingConfig(process.env);
const windowsSecurity = resolveWindowsPackagingConfig(process.env);
const platformExtraResources = resolvePackagerExtraResources(resolveTargetPlatform());

const config: ForgeConfig = {
  packagerConfig: {
    name: 'nxrpc',
    executableName: 'nxrpc',
    icon: APP_ICON_BASE_PATH,
    ...(platformExtraResources ? { extraResource: platformExtraResources } : {}),
    appBundleId: 'dev.nxrpc.app',
    appCategoryType: 'public.app-category.utilities',
    asar: true,
    win32metadata: {
      CompanyName: 'nxrpc',
      FileDescription: 'nxrpc — Nintendo Switch Discord Rich Presence',
      OriginalFilename: 'nxrpc.exe',
      ProductName: 'nxrpc',
      InternalName: 'nxrpc',
    },
    protocols: [
      {
        name: 'Nintendo Account OAuth Callback',
        schemes: ['npf71b963c1b7b6d119'],
      },
    ],
    extendInfo: {
      LSUIElement: true,
    },
    ...macSecurity,
    ...(windowsSecurity.windowsSign ? { windowsSign: windowsSecurity.windowsSign } : {}),
  },
  hooks: {
    prePackage: async (forgeConfig, platform) => {
      if (!forgeConfig.packagerConfig) {
        return;
      }
      const extraResource = resolvePackagerExtraResources(platform as NodeJS.Platform);
      if (extraResource) {
        forgeConfig.packagerConfig.extraResource = extraResource;
      } else {
        delete forgeConfig.packagerConfig.extraResource;
      }
    },
  },
  makers: [
    new MakerZIP({}, ['darwin', 'win32']),
    new MakerDMG({
      format: 'ULFO',
    }),
    new MakerInnoSetup({
      setupIconFile: WINDOWS_ICON_PATH,
      ...(windowsSecurity.innoSignToolCommand
        ? { signToolCommand: windowsSecurity.innoSignToolCommand }
        : {}),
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
