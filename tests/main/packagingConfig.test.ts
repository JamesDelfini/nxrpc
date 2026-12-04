import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import forgeConfig, { resolveMacPackagingConfig } from '../../forge.config';

const ROOT_DIR = path.resolve(__dirname, '../..');

describe('Ticket 06: Electron Forge macOS Hardened Runtime, local signing & notarization config', () => {
  it('defines entitlements.mac.plist with Hardened Runtime V8/network keys and without App Sandbox', () => {
    const plistPath = path.join(ROOT_DIR, 'entitlements.mac.plist');
    expect(fs.existsSync(plistPath)).toBe(true);
    const content = fs.readFileSync(plistPath, 'utf8');
    expect(content).toContain('<key>com.apple.security.cs.allow-jit</key>');
    expect(content).toContain('<key>com.apple.security.cs.allow-unsigned-executable-memory</key>');
    expect(content).toContain('<key>com.apple.security.network.client</key>');
    expect(content).not.toContain('com.apple.security.app-sandbox');
  });

  it('configures macOS bundle metadata, LSUIElement, and DMG/ZIP makers in forge.config.ts', () => {
    expect(forgeConfig.packagerConfig).toMatchObject({
      name: 'nxrpc',
      executableName: 'nxrpc',
      appBundleId: 'dev.nxrpc.app',
      appCategoryType: 'public.app-category.utilities',
      asar: true,
      protocols: [
        {
          name: 'Nintendo Account OAuth Callback',
          schemes: ['npf71b963c1b7b6d119'],
        },
      ],
      extendInfo: expect.objectContaining({
        LSUIElement: true,
      }),
    });
    expect(forgeConfig.makers?.map((maker) => maker.constructor.name)).toEqual(['MakerZIP', 'MakerDMG']);
  });

  it('prefers stable local signing identity for Keychain safeStorage ACLs and falls back to ad-hoc Hardened Runtime when no cert is installed', () => {
    const entitlementsPath = path.join(ROOT_DIR, 'entitlements.mac.plist');

    // Local "nxrpc Local" self-signed identity selected automatically for Keychain ACL stability
    const localSelfSigned = resolveMacPackagingConfig(
      {},
      ['nxrpc Local', 'Apple Development: Dev (TEAM123)'],
      entitlementsPath,
    );
    expect(localSelfSigned.osxSign).toMatchObject({
      identity: 'nxrpc Local',
      identityValidation: true,
      continueOnError: false,
    });
    expect(localSelfSigned.osxSign?.optionsForFile?.('nxrpc.app', { platform: 'darwin' })).toEqual({
      hardenedRuntime: false,
      entitlements: entitlementsPath,
      timestamp: 'none',
    });
    expect(localSelfSigned.osxNotarize).toBeUndefined();

    // No certificates available -> ad-hoc signing with local entitlements (no Team ID library validation lock)
    const adHoc = resolveMacPackagingConfig({}, [], entitlementsPath);
    expect(adHoc.osxSign).toMatchObject({
      identity: '-',
      identityValidation: false,
      continueOnError: false,
    });
    expect(adHoc.osxSign?.optionsForFile?.('nxrpc.app', { platform: 'darwin' })).toEqual({
      hardenedRuntime: false,
      entitlements: entitlementsPath,
      timestamp: 'none',
    });
    expect(adHoc.osxNotarize).toBeUndefined();
  });

  it('wires explicit Developer ID signing and all notarytool credential strategies for public DMG/ZIP releases', () => {
    const entitlementsPath = path.join(ROOT_DIR, 'entitlements.mac.plist');

    const withPassword = resolveMacPackagingConfig(
      {
        APPLE_SIGNING_IDENTITY: 'Developer ID Application: Example (TEAM123)',
        APPLE_ID: 'dev@example.com',
        APPLE_PASSWORD: 'app-specific-password',
        APPLE_TEAM_ID: 'TEAM123',
      },
      [],
      entitlementsPath,
    );
    expect(withPassword.osxSign).toMatchObject({
      identity: 'Developer ID Application: Example (TEAM123)',
      identityValidation: true,
      continueOnError: false,
    });
    expect(withPassword.osxSign?.optionsForFile?.('nxrpc.app', { platform: 'darwin' })).toEqual({
      hardenedRuntime: true,
      entitlements: entitlementsPath,
    });
    expect(withPassword.osxNotarize).toEqual({
      appleId: 'dev@example.com',
      appleIdPassword: 'app-specific-password',
      teamId: 'TEAM123',
    });

    const withApiKey = resolveMacPackagingConfig(
      {
        APPLE_SIGNING_IDENTITY: 'Developer ID Application: Example (TEAM123)',
        APPLE_API_KEY: '/tmp/AuthKey.p8',
        APPLE_API_KEY_ID: 'KEY123',
        APPLE_API_ISSUER: 'ISSUER-UUID',
      },
      [],
      entitlementsPath,
    );
    expect(withApiKey.osxNotarize).toEqual({
      appleApiKey: '/tmp/AuthKey.p8',
      appleApiKeyId: 'KEY123',
      appleApiIssuer: 'ISSUER-UUID',
    });

    const withKeychainProfile = resolveMacPackagingConfig(
      {
        APPLE_SIGNING_IDENTITY: 'Developer ID Application: Example (TEAM123)',
        APPLE_KEYCHAIN_PROFILE: 'nxrpc-notary',
      },
      [],
      entitlementsPath,
    );
    expect(withKeychainProfile.osxNotarize).toEqual({
      keychainProfile: 'nxrpc-notary',
    });
  });
});
