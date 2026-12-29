import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MakerOptions } from '@electron-forge/maker-base';
import { Data } from 'resedit';
import { describe, expect, it } from 'vitest';
import forgeConfig, {
  resolveDmgArtifactFilename,
  resolveMacPackagingConfig,
  resolvePackagerExtraResources,
  resolveTargetPlatform,
  resolveWindowsPackagingConfig,
  resolveZipArtifactFilename,
} from '../../forge.config';
import { resolveWindowsWindowIconPath } from '../../src/main/windowIcon';
import {
  buildInnoSetupScript,
  MakerInnoSetup,
  resolveInnoOutputBaseFilename,
} from '../../src/packaging/makerInnoSetup';

const ROOT_DIR = path.resolve(__dirname, '../..');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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
    expect(forgeConfig.makers?.map((maker) => maker.constructor.name)).toEqual([
      'MakerZIP',
      'MakerDMG',
      'MakerInnoSetup',
    ]);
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

describe('Ticket 04: Cross-platform app icons (.ico & .icns) & Windows Inno Setup packaging', () => {
  it('ships valid multi-size .ico and .icns assets with a reproducible generator script and wires packagerConfig.icon', () => {
    const generatorPath = path.join(ROOT_DIR, 'scripts', 'generate-icons.mjs');
    const iconBasePath = path.join(ROOT_DIR, 'assets', 'icons', 'nxrpc');
    const icoPath = `${iconBasePath}.ico`;
    const icnsPath = `${iconBasePath}.icns`;

    expect(fs.existsSync(generatorPath)).toBe(true);
    expect(fs.existsSync(icoPath)).toBe(true);
    expect(fs.existsSync(icnsPath)).toBe(true);

    // Validate Windows multi-resolution .ico header, directory entries, and resedit compatibility
    const icoBuf = fs.readFileSync(icoPath);
    expect(icoBuf.readUInt16LE(0)).toBe(0); // reserved
    expect(icoBuf.readUInt16LE(2)).toBe(1); // type = ICO
    const icoCount = icoBuf.readUInt16LE(4);
    expect(icoCount).toBeGreaterThanOrEqual(6);

    const icoSizes: number[] = [];
    for (let i = 0; i < icoCount; i += 1) {
      const entryOffset = 6 + i * 16;
      const width = icoBuf[entryOffset] === 0 ? 256 : icoBuf[entryOffset]!;
      const height = icoBuf[entryOffset + 1] === 0 ? 256 : icoBuf[entryOffset + 1]!;
      const bytesInRes = icoBuf.readUInt32LE(entryOffset + 8);
      const imageOffset = icoBuf.readUInt32LE(entryOffset + 12);
      expect(width).toBe(height);
      expect(bytesInRes).toBeGreaterThan(0);
      expect(imageOffset + bytesInRes).toBeLessThanOrEqual(icoBuf.length);
      icoSizes.push(width);
    }
    expect(icoSizes).toEqual(expect.arrayContaining([16, 24, 32, 48, 64, 128, 256]));

    const parsedIco = Data.IconFile.from(icoBuf);
    expect(parsedIco.icons).toHaveLength(icoCount);

    // Validate macOS .icns magic header, total length, and PNG chunk payloads
    const icnsBuf = fs.readFileSync(icnsPath);
    expect(icnsBuf.subarray(0, 4).toString('ascii')).toBe('icns');
    expect(icnsBuf.readUInt32BE(4)).toBe(icnsBuf.length);

    const chunkTypes: string[] = [];
    let offset = 8;
    while (offset < icnsBuf.length) {
      const type = icnsBuf.subarray(offset, offset + 4).toString('ascii');
      const chunkLength = icnsBuf.readUInt32BE(offset + 4);
      expect(chunkLength).toBeGreaterThan(16);
      expect(offset + chunkLength).toBeLessThanOrEqual(icnsBuf.length);
      const payload = icnsBuf.subarray(offset + 8, offset + chunkLength);
      expect(payload.subarray(0, 8)).toEqual(PNG_SIGNATURE);
      chunkTypes.push(type);
      offset += chunkLength;
    }
    expect(offset).toBe(icnsBuf.length);
    expect(chunkTypes).toEqual(
      expect.arrayContaining(['icp4', 'icp5', 'icp6', 'ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14']),
    );

    // Validate Electron Forge packagerConfig icon base path, platform-scoped extraResource, and win32metadata
    expect(forgeConfig.packagerConfig?.icon).toBe(iconBasePath);
    expect(resolvePackagerExtraResources('win32')).toEqual([icoPath]);
    expect(resolvePackagerExtraResources('darwin')).toBeUndefined();
    expect(resolveTargetPlatform(['node', 'forge', '--platform=win32'], 'darwin')).toBe('win32');
    expect(resolveTargetPlatform(['node', 'forge', '--platform', 'win32'], 'darwin')).toBe('win32');
    expect(resolveTargetPlatform(['node', 'forge'], 'darwin')).toBe('darwin');
    expect(forgeConfig.packagerConfig?.extraResource).toEqual(
      process.platform === 'win32' ? [icoPath] : undefined,
    );
    expect(forgeConfig.packagerConfig?.win32metadata).toMatchObject({
      ProductName: 'nxrpc',
      OriginalFilename: 'nxrpc.exe',
      InternalName: 'nxrpc',
    });
  });

  it('resolves the Windows BrowserWindow .ico path for packaged resources and dev workspace without affecting macOS', () => {
    const devIcoPath = path.join(ROOT_DIR, 'assets', 'icons', 'nxrpc.ico');
    const packagedIcoPath = path.join('/fake-packaged/resources', 'nxrpc.ico');

    expect(
      resolveWindowsWindowIconPath({
        platform: 'win32',
        isPackaged: true,
        resourcesPath: '/fake-packaged/resources',
        appPath: '/fake-packaged/resources/app.asar',
        existsSync: (candidate) => candidate === packagedIcoPath,
      }),
    ).toBe(packagedIcoPath);

    expect(
      resolveWindowsWindowIconPath({
        platform: 'win32',
        isPackaged: false,
        resourcesPath: '/electron/resources',
        appPath: ROOT_DIR,
      }),
    ).toBe(devIcoPath);

    expect(
      resolveWindowsWindowIconPath({
        platform: 'darwin',
        isPackaged: false,
        resourcesPath: '/electron/resources',
        appPath: ROOT_DIR,
      }),
    ).toBeUndefined();

    expect(
      resolveWindowsWindowIconPath({
        platform: 'win32',
        isPackaged: true,
        resourcesPath: '/missing/resources',
        appPath: '/missing/app',
        existsSync: () => false,
      }),
    ).toBeUndefined();
  });

  it('registers MakerZIP for darwin and win32, retains MakerDMG for darwin, and registers MakerInnoSetup for win32', () => {
    const makers = forgeConfig.makers ?? [];
    const byName = new Map(makers.map((maker) => [maker.constructor.name, maker]));

    const zipMaker = byName.get('MakerZIP');
    const dmgMaker = byName.get('MakerDMG');
    const innoMaker = byName.get('MakerInnoSetup');

    expect(zipMaker?.platforms).toEqual(['darwin', 'win32']);
    expect(dmgMaker?.platforms).toContain('darwin');
    expect(dmgMaker?.platforms).not.toContain('win32');
    expect(innoMaker?.platforms).toEqual(['win32']);
  });

  it('generates Inno Setup .iss scripts for x64 and arm64 with per-user install, shortcut checkboxes, protocol registration, and uninstall cleanup', () => {
    const iconPath = path.join(ROOT_DIR, 'assets', 'icons', 'nxrpc.ico');

    const x64Script = buildInnoSetupScript({
      appName: 'nxrpc',
      version: '1.0.0',
      targetArch: 'x64',
      sourceDir: 'C:\\build\\out\\nxrpc-win32-x64',
      outputDir: 'C:\\build\\out\\make\\inno-setup\\x64',
      outputBaseFilename: 'nxrpc-1.0.0-windows-x64-setup',
      setupIconFile: iconPath,
    });

    // Wizard, per-user path, icon, and x64 architecture guards
    expect(x64Script).toContain('WizardStyle=modern');
    expect(x64Script).toContain('PrivilegesRequired=lowest');
    expect(x64Script).toContain('DefaultDirName={localappdata}\\Programs\\nxrpc');
    expect(x64Script).toContain(`SetupIconFile=${iconPath}`);
    expect(x64Script).toContain('UninstallDisplayIcon={app}\\nxrpc.exe');
    expect(x64Script).toContain('OutputBaseFilename=nxrpc-1.0.0-windows-x64-setup');
    expect(x64Script).toContain('ArchitecturesAllowed=x64compatible');
    expect(x64Script).toContain('ArchitecturesInstallIn64BitMode=x64compatible');

    // Interactive Start Menu and Desktop shortcut task checkboxes checked by default
    expect(x64Script).toContain('[Tasks]');
    const startMenuTaskLine = x64Script
      .split('\n')
      .find((line) => line.includes('Name: "startmenuicon"'));
    const desktopTaskLine = x64Script
      .split('\n')
      .find((line) => line.includes('Name: "desktopicon"'));
    expect(startMenuTaskLine).toBeDefined();
    expect(desktopTaskLine).toBeDefined();
    expect(startMenuTaskLine).not.toContain('unchecked');
    expect(desktopTaskLine).not.toContain('unchecked');
    expect(x64Script).toContain('Name: "{userprograms}\\nxrpc"; Filename: "{app}\\nxrpc.exe"; Tasks: startmenuicon');
    expect(x64Script).toContain('Name: "{userdesktop}\\nxrpc"; Filename: "{app}\\nxrpc.exe"; Tasks: desktopicon');

    // Finish-page Launch nxrpc checkbox
    expect(x64Script).toContain('[Run]');
    expect(x64Script).toContain(
      'Filename: "{app}\\nxrpc.exe"; Description: "Launch nxrpc"; Flags: nowait postinstall skipifsilent',
    );

    // Custom OAuth URL protocol registration & uninstall removal
    expect(x64Script).toContain(
      'Root: HKCU; Subkey: "Software\\Classes\\npf71b963c1b7b6d119"; ValueType: string; ValueName: ""; ValueData: "URL:Nintendo Account OAuth Callback"; Flags: uninsdeletekey',
    );
    expect(x64Script).toContain(
      'Root: HKCU; Subkey: "Software\\Classes\\npf71b963c1b7b6d119"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""',
    );
    expect(x64Script).toContain(
      'Root: HKCU; Subkey: "Software\\Classes\\npf71b963c1b7b6d119\\shell\\open\\command"; ValueType: string; ValueName: ""; ValueData: """{app}\\nxrpc.exe"" ""%1"""',
    );

    // Uninstall cleanup of Windows Launch at Login Run registry entries
    expect(x64Script).toContain(
      'Root: HKCU; Subkey: "Software\\Microsoft\\Windows\\CurrentVersion\\Run"; ValueType: none; ValueName: "electron.app.nxrpc"; Flags: uninsdeletevalue dontcreatekey',
    );
    expect(x64Script).toContain(
      'Root: HKCU; Subkey: "Software\\Microsoft\\Windows\\CurrentVersion\\Run"; ValueType: none; ValueName: "nxrpc"; Flags: uninsdeletevalue dontcreatekey',
    );

    // Default unsigned build omits SignTool directives
    expect(x64Script).not.toContain('SignTool=');
    expect(x64Script).not.toContain('SignedUninstaller=');

    // Verify arm64 architecture guards and output filename
    const arm64Script = buildInnoSetupScript({
      appName: 'nxrpc',
      version: '1.0.0',
      targetArch: 'arm64',
      sourceDir: 'C:\\build\\out\\nxrpc-win32-arm64',
      outputDir: 'C:\\build\\out\\make\\inno-setup\\arm64',
      outputBaseFilename: 'nxrpc-1.0.0-windows-arm64-setup',
      setupIconFile: iconPath,
    });

    expect(arm64Script).toContain('OutputBaseFilename=nxrpc-1.0.0-windows-arm64-setup');
    expect(arm64Script).toContain('ArchitecturesAllowed=arm64');
    expect(arm64Script).toContain('ArchitecturesInstallIn64BitMode=arm64');
  });

  it('defaults Windows packaging to unsigned and supports optional Authenticode certificate and SignTool env hooks', () => {
    expect(resolveWindowsPackagingConfig({})).toEqual({});
    expect(
      resolveWindowsPackagingConfig({
        NXRPC_SKIP_SIGN: '1',
        WINDOWS_CERTIFICATE_FILE: 'C:\\certs\\nxrpc.pfx',
        WINDOWS_CERTIFICATE_PASSWORD: 'secret',
      }),
    ).toEqual({});

    const withCert = resolveWindowsPackagingConfig({
      WINDOWS_SIGNTOOL_PATH: 'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\x64\\signtool.exe',
      WINDOWS_CERTIFICATE_FILE: 'C:\\My Certs\\nxrpc cert.pfx',
      WINDOWS_CERTIFICATE_PASSWORD: 'test password',
      WINDOWS_TIMESTAMP_SERVER: 'http://timestamp.sectigo.com',
    });
    expect(withCert.windowsSign).toEqual({
      signToolPath: 'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\x64\\signtool.exe',
      certificateFile: 'C:\\My Certs\\nxrpc cert.pfx',
      certificatePassword: 'test password',
      timestampServer: 'http://timestamp.sectigo.com',
    });
    expect(withCert.innoSignToolCommand).toBe(
      '$qC:\\Program Files (x86)\\Windows Kits\\10\\bin\\x64\\signtool.exe$q sign /fd sha256 /tr http://timestamp.sectigo.com /td sha256 /f $qC:\\My Certs\\nxrpc cert.pfx$q /p $qtest password$q $f',
    );
    expect(withCert.innoSignToolCommand).not.toContain('"');

    const withDefaultSignTool = resolveWindowsPackagingConfig({
      WINDOWS_CERTIFICATE_FILE: 'C:\\certs\\nxrpc.pfx',
    });
    expect(withDefaultSignTool.innoSignToolCommand).toBe(
      '$qsigntool.exe$q sign /fd sha256 /tr http://timestamp.digicert.com /td sha256 /f $qC:\\certs\\nxrpc.pfx$q $f',
    );
    expect(withDefaultSignTool.innoSignToolCommand).not.toContain('"');

    const withExplicitCommand = resolveWindowsPackagingConfig({
      WINDOWS_SIGN_COMMAND: 'signtool.exe sign /fd sha256 /a $f',
    });
    expect(withExplicitCommand.windowsSign).toBeUndefined();
    expect(withExplicitCommand.innoSignToolCommand).toBe('signtool.exe sign /fd sha256 /a $f');
  });

  it('compiles x64 and arm64 Inno Setup installers via MakerInnoSetup.make with optional SignTool arguments', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nxrpc-maker-test-'));
    try {
      const makeDir = path.join(tempRoot, 'make');
      const packagedDir = path.join(tempRoot, 'nxrpc-win32-arm64');
      fs.mkdirSync(packagedDir, { recursive: true });

      const invocations: Array<{ file: string; args: string[]; scriptContent: string }> = [];
      const maker = new MakerInnoSetup({
        executableName: 'nxrpc-custom',
        setupIconFile: path.join(ROOT_DIR, 'assets', 'icons', 'nxrpc.ico'),
        isccPath: 'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
        signToolName: 'nxrpcSign',
        signToolCommand:
          '"C:\\Program Files (x86)\\Windows Kits\\10\\bin\\x64\\signtool.exe" sign /fd sha256 /f "C:\\My Certs\\nxrpc.pfx" $f',
        execFile: async (file, args) => {
          const issPath = args.at(-1)!;
          invocations.push({
            file,
            args,
            scriptContent: fs.readFileSync(issPath, 'utf8'),
          });
        },
      });
      await maker.prepareConfig('arm64');

      const artifacts = await maker.make({
        dir: packagedDir,
        makeDir,
        appName: 'nxrpc',
        targetPlatform: 'win32',
        targetArch: 'arm64',
        packageJSON: { version: '1.0.0' },
        forgeConfig: {} as MakerOptions['forgeConfig'],
      });

      const expectedExe = path.join(makeDir, 'inno-setup', 'arm64', 'nxrpc-1.0.0-windows-arm64-setup.exe');
      expect(artifacts).toEqual([expectedExe]);
      expect(invocations).toHaveLength(1);
      expect(invocations[0]!.file).toBe('C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe');
      expect(invocations[0]!.args[0]).toBe(
        '/SnxrpcSign=$qC:\\Program Files (x86)\\Windows Kits\\10\\bin\\x64\\signtool.exe$q sign /fd sha256 /f $qC:\\My Certs\\nxrpc.pfx$q $f',
      );
      expect(invocations[0]!.args[0]).not.toContain('"');
      expect(invocations[0]!.scriptContent).toContain('ArchitecturesAllowed=arm64');
      expect(invocations[0]!.scriptContent).toContain('UninstallDisplayIcon={app}\\nxrpc-custom.exe');
      expect(invocations[0]!.scriptContent).toContain('SignTool=nxrpcSign');
      expect(invocations[0]!.scriptContent).toContain('SignedUninstaller=yes');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('formats all release artifact filenames with explicit macos and windows identifiers', () => {
    expect(resolveDmgArtifactFilename('nxrpc', '1.3.1', 'arm64')).toBe('nxrpc-1.3.1-macos-arm64.dmg');
    expect(resolveZipArtifactFilename('nxrpc', '1.3.1', 'darwin', 'arm64')).toBe(
      'nxrpc-1.3.1-macos-arm64.zip',
    );
    expect(resolveZipArtifactFilename('nxrpc', '1.3.1', 'win32', 'x64')).toBe(
      'nxrpc-1.3.1-windows-x64-portable.zip',
    );
    expect(resolveZipArtifactFilename('nxrpc', '1.3.1', 'win32', 'arm64')).toBe(
      'nxrpc-1.3.1-windows-arm64-portable.zip',
    );
    expect(resolveInnoOutputBaseFilename('nxrpc', '1.3.1', 'x64')).toBe(
      'nxrpc-1.3.1-windows-x64-setup',
    );
    expect(resolveInnoOutputBaseFilename('nxrpc', '1.3.1', 'arm64')).toBe(
      'nxrpc-1.3.1-windows-arm64-setup',
    );
  });
});
