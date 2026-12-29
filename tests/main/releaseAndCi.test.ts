import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT_DIR = path.resolve(__dirname, '../..');
import {
  assertRequiredPlatforms,
  discoverReleaseArtifacts,
  getExpectedArtifactFilenames,
  verifyPackagingSummary,
  verifyWindowsPackagedBundles,
  writeReleaseSummary,
} from '../../scripts/release-lib.mjs';
import {
  findPackagedApp,
  validateSmokeReadyReport,
} from '../../scripts/smoke-lib.mjs';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeSampleFile(filePath: string, content: string): { sizeBytes: number; sha256: string } {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const buf = Buffer.from(content, 'utf8');
  fs.writeFileSync(filePath, buf);
  return {
    sizeBytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Ticket 05: Cross-platform release packaging, smoke harness, and CI workflow', () => {
  it('discovers macOS and Windows release artifacts, writes unified SHA256SUMS.txt, and generates combined Gatekeeper + SmartScreen release notes', () => {
    const root = makeTempDir('nxrpc-release-test-');
    const artifactsRoot = path.join(root, 'artifacts');
    const summaryOutDir = path.join(root, 'summary');

    const macDmg = writeSampleFile(
      path.join(artifactsRoot, 'release-macos-arm64', 'dmg', 'arm64', 'nxrpc-1.0.0-macos-arm64.dmg'),
      'fake-mac-dmg-binary',
    );
    const macZip = writeSampleFile(
      path.join(artifactsRoot, 'release-macos-arm64', 'zip', 'darwin', 'arm64', 'nxrpc-1.0.0-macos-arm64.zip'),
      'fake-mac-zip-binary',
    );
    const macX64Dmg = writeSampleFile(
      path.join(artifactsRoot, 'release-macos-x64', 'dmg', 'x64', 'nxrpc-1.0.0-macos-x64.dmg'),
      'fake-mac-x64-dmg-binary',
    );
    const macX64Zip = writeSampleFile(
      path.join(artifactsRoot, 'release-macos-x64', 'zip', 'darwin', 'x64', 'nxrpc-1.0.0-macos-x64.zip'),
      'fake-mac-x64-zip-binary',
    );
    const winX64Setup = writeSampleFile(
      path.join(artifactsRoot, 'release-windows-x64', 'inno-setup', 'x64', 'nxrpc-1.0.0-windows-x64-setup.exe'),
      'fake-win-x64-setup-binary',
    );
    const winX64Zip = writeSampleFile(
      path.join(artifactsRoot, 'release-windows-x64', 'zip', 'win32', 'x64', 'nxrpc-1.0.0-windows-x64-portable.zip'),
      'fake-win-x64-zip-binary',
    );
    const winArm64Setup = writeSampleFile(
      path.join(artifactsRoot, 'release-windows-arm64', 'inno-setup', 'arm64', 'nxrpc-1.0.0-windows-arm64-setup.exe'),
      'fake-win-arm64-setup-binary',
    );
    const winArm64Zip = writeSampleFile(
      path.join(artifactsRoot, 'release-windows-arm64', 'zip', 'win32', 'arm64', 'nxrpc-1.0.0-windows-arm64-portable.zip'),
      'fake-win-arm64-zip-binary',
    );
    // Unrelated file should be ignored
    writeSampleFile(path.join(artifactsRoot, 'release-windows-x64', 'README.txt'), 'ignore me');

    const artifacts = discoverReleaseArtifacts(artifactsRoot);
    expect(artifacts.map((a) => ({ filename: a.filename, platform: a.platform }))).toEqual([
      { filename: 'nxrpc-1.0.0-macos-arm64.dmg', platform: 'macos' },
      { filename: 'nxrpc-1.0.0-macos-arm64.zip', platform: 'macos' },
      { filename: 'nxrpc-1.0.0-macos-x64.dmg', platform: 'macos' },
      { filename: 'nxrpc-1.0.0-macos-x64.zip', platform: 'macos' },
      { filename: 'nxrpc-1.0.0-windows-arm64-portable.zip', platform: 'windows' },
      { filename: 'nxrpc-1.0.0-windows-arm64-setup.exe', platform: 'windows' },
      { filename: 'nxrpc-1.0.0-windows-x64-portable.zip', platform: 'windows' },
      { filename: 'nxrpc-1.0.0-windows-x64-setup.exe', platform: 'windows' },
    ]);

    const { checksumsPath, releaseNotesPath } = writeReleaseSummary({
      tag: 'v1.0.0',
      artifacts,
      outDir: summaryOutDir,
    });

    const checksums = fs.readFileSync(checksumsPath, 'utf8');
    expect(checksums).toBe(
      [
        `${macDmg.sha256}  nxrpc-1.0.0-macos-arm64.dmg`,
        `${macZip.sha256}  nxrpc-1.0.0-macos-arm64.zip`,
        `${macX64Dmg.sha256}  nxrpc-1.0.0-macos-x64.dmg`,
        `${macX64Zip.sha256}  nxrpc-1.0.0-macos-x64.zip`,
        `${winArm64Zip.sha256}  nxrpc-1.0.0-windows-arm64-portable.zip`,
        `${winArm64Setup.sha256}  nxrpc-1.0.0-windows-arm64-setup.exe`,
        `${winX64Zip.sha256}  nxrpc-1.0.0-windows-x64-portable.zip`,
        `${winX64Setup.sha256}  nxrpc-1.0.0-windows-x64-setup.exe`,
        '',
      ].join('\n'),
    );

    const notes = fs.readFileSync(releaseNotesPath, 'utf8');
    expect(notes).toContain('# nxrpc v1.0.0');
    expect(notes).toContain('## macOS Downloads');
    expect(notes).toContain('nxrpc-1.0.0-macos-arm64.dmg');
    expect(notes).toContain('nxrpc-1.0.0-macos-arm64.zip');
    expect(notes).toContain('nxrpc-1.0.0-macos-x64.dmg');
    expect(notes).toContain('nxrpc-1.0.0-macos-x64.zip');
    expect(notes).toContain('Apple Silicon - arm64');
    expect(notes).toContain('Intel - x64');
    expect(notes).toContain('## Windows 11 Downloads');
    expect(notes).toContain('nxrpc-1.0.0-windows-x64-setup.exe');
    expect(notes).toContain('nxrpc-1.0.0-windows-arm64-setup.exe');
    expect(notes).toContain('nxrpc-1.0.0-windows-x64-portable.zip');
    expect(notes).toContain('nxrpc-1.0.0-windows-arm64-portable.zip');
    expect(notes).toContain('Gatekeeper');
    expect(notes).toContain('Open Anyway');
    expect(notes).toContain('SmartScreen');
    expect(notes).toContain('Run anyway');
    expect(notes).toContain('## Easy Setup Guide');
    expect(notes).toContain('Watcher Account');
    expect(notes).toContain('Target Profile');
    expect(notes).toContain('README.md#easy-setup-guide');
    expect(notes).toContain('docs/images/guided-setup.png');
    expect(notes).toContain('docs/images/live-dashboard.png');
    expect(notes).not.toContain('Discord Application IDs for **Nintendo Switch** and **Nintendo Switch 2**');
  });

  it('validates packaged Windows x64/arm64 bundles, rejects duplicate filenames, and enforces required CI platforms', () => {
    const root = makeTempDir('nxrpc-win-validate-test-');
    const outDir = path.join(root, 'out');

    // Missing Windows bundle fails clearly
    expect(() => verifyWindowsPackagedBundles(outDir, ['x64'])).toThrow(/nxrpc-win32-x64/);

    // Valid x64 & arm64 bundles pass
    writeSampleFile(path.join(outDir, 'nxrpc-win32-x64', 'nxrpc.exe'), 'MZ-x64');
    writeSampleFile(path.join(outDir, 'nxrpc-win32-x64', 'resources', 'nxrpc.ico'), 'ICO-x64');
    writeSampleFile(path.join(outDir, 'nxrpc-win32-arm64', 'nxrpc.exe'), 'MZ-arm64');
    writeSampleFile(path.join(outDir, 'nxrpc-win32-arm64', 'resources', 'nxrpc.ico'), 'ICO-arm64');
    expect(verifyWindowsPackagedBundles(outDir, ['x64', 'arm64'])).toHaveLength(2);

    // Missing icon inside bundle fails clearly
    fs.rmSync(path.join(outDir, 'nxrpc-win32-arm64', 'resources', 'nxrpc.ico'));
    expect(() => verifyWindowsPackagedBundles(outDir, ['arm64'])).toThrow(/nxrpc\.ico/);

    // Duplicate artifact filenames fail clearly
    const dupRoot = path.join(root, 'dup');
    writeSampleFile(path.join(dupRoot, 'a', 'nxrpc-1.0.0-windows-x64-setup.exe'), 'one');
    writeSampleFile(path.join(dupRoot, 'b', 'nxrpc-1.0.0-windows-x64-setup.exe'), 'two');
    expect(() => discoverReleaseArtifacts(dupRoot)).toThrow(/Duplicate release artifact/);

    // Required platforms guard catches missing macOS or Windows artifacts
    const winOnlyRoot = path.join(root, 'win-only');
    writeSampleFile(path.join(winOnlyRoot, 'nxrpc-1.0.0-windows-x64-setup.exe'), 'setup');
    const winOnly = discoverReleaseArtifacts(winOnlyRoot);
    expect(() => assertRequiredPlatforms(winOnly, ['macos', 'windows'])).toThrow(/macos/);
    expect(() => assertRequiredPlatforms(winOnly, ['windows'])).not.toThrow();
  });

  it('locates packaged macOS .app and Windows .exe bundles and validates OS-specific smoke reports', () => {
    const root = makeTempDir('nxrpc-smoke-lib-test-');
    const outDir = path.join(root, 'out');

    // Create both darwin-arm64, win32-x64, and win32-arm64 packaged layouts
    const macBinary = path.join(outDir, 'nxrpc-darwin-arm64', 'nxrpc.app', 'Contents', 'MacOS', 'nxrpc');
    const winX64Exe = path.join(outDir, 'nxrpc-win32-x64', 'nxrpc.exe');
    const winArm64Exe = path.join(outDir, 'nxrpc-win32-arm64', 'nxrpc.exe');
    writeSampleFile(macBinary, 'mach-o');
    writeSampleFile(winX64Exe, 'pe-x64');
    writeSampleFile(path.join(outDir, 'nxrpc-win32-x64', 'resources', 'nxrpc.ico'), 'ico');
    writeSampleFile(winArm64Exe, 'pe-arm64');
    writeSampleFile(path.join(outDir, 'nxrpc-win32-arm64', 'resources', 'nxrpc.ico'), 'ico');

    expect(findPackagedApp(outDir, 'darwin', 'arm64')).toEqual({
      platform: 'darwin',
      appPath: path.join(outDir, 'nxrpc-darwin-arm64', 'nxrpc.app'),
      binaryPath: macBinary,
    });
    expect(findPackagedApp(outDir, 'win32', 'arm64')).toEqual({
      platform: 'win32',
      appPath: path.join(outDir, 'nxrpc-win32-arm64'),
      binaryPath: winArm64Exe,
    });
    expect(findPackagedApp(outDir, 'win32', 'x64')).toEqual({
      platform: 'win32',
      appPath: path.join(outDir, 'nxrpc-win32-x64'),
      binaryPath: winX64Exe,
    });

    const smokeTempDir = path.join(root, 'userData');
    const baseFullWindowCheck = {
      hasProcess: false,
      hasRequire: false,
      hasBridge: true,
      hasPreviewStubBridge: false,
      initialAuthStatus: 'unauthenticated',
      initialPreviewMode: 'idle',
      initialGameName: null,
      initialGracePeriodSec: 180,
      initialAutoUpdate: true,
      initialUpdateStatus: 'idle',
      updatedPublishRpc: false,
      updatedShowInDock: true,
      updatedAutoUpdate: false,
      updatedPreviewMode: 'paused',
      gracePeriodAfterUpdate: 120,
      restoredShowInDock: false,
      restoredAutoUpdate: true,
      hasShowInDockSwitch: false,
      hasLaunchAtLoginSwitch: false,
      hasAutoUpdateSwitch: false,
      hasExpectedText: true,
      leaksPlaytime: false,
    };
    const basePopoverCheck = {
      hasProcess: false,
      hasRequire: false,
      hasBridge: true,
      gracePeriodSec: 180,
      hasDockSwitchInPopover: false,
      hasLaunchSwitchInPopover: false,
      hasAutoUpdateSwitchInPopover: false,
    };

    expect(() =>
      validateSmokeReadyReport(
        {
          phase: 'ready',
          platform: 'darwin',
          isPackaged: true,
          userDataPath: smokeTempDir,
          windows: [
            { kind: 'full', sandbox: true, contextIsolation: true, nodeIntegration: false, initialVisible: true },
            { kind: 'popover', sandbox: true, contextIsolation: true, nodeIntegration: false, initialVisible: false },
          ],
          tabMetrics: [
            { pid: 101, sandboxed: true },
            { pid: 102, sandboxed: true },
          ],
          trays: [
            {
              isTemplateImage: true,
              representations: [
                { width: 18, height: 18, scaleFactor: 1, isPng: true },
                { width: 36, height: 36, scaleFactor: 2, isPng: true },
              ],
            },
          ],
          fullWindowCheck: {
            ...baseFullWindowCheck,
            initialPlatform: 'darwin',
            renderedPlatform: 'darwin',
          },
          popoverCheck: basePopoverCheck,
        },
        { platform: 'darwin', smokeTempDir },
      ),
    ).not.toThrow();

    const validWinReport = {
      phase: 'ready',
      platform: 'win32',
      isPackaged: true,
      userDataPath: smokeTempDir,
      windows: [
        { kind: 'full', sandbox: true, contextIsolation: true, nodeIntegration: false, initialVisible: true },
        { kind: 'popover', sandbox: true, contextIsolation: true, nodeIntegration: false, initialVisible: false },
      ],
      tabMetrics: [
        { pid: 201, sandboxed: true },
        { pid: 202, sandboxed: true },
      ],
      trays: [
        {
          isTemplateImage: false,
          representations: [
            { width: 16, height: 16, scaleFactor: 1, isPng: true },
            { width: 24, height: 24, scaleFactor: 1.5, isPng: true },
            { width: 32, height: 32, scaleFactor: 2, isPng: true },
          ],
        },
      ],
      fullWindowCheck: {
        ...baseFullWindowCheck,
        initialPlatform: 'win32',
        renderedPlatform: 'win32',
      },
      popoverCheck: basePopoverCheck,
    };

    expect(() =>
      validateSmokeReadyReport(validWinReport, { platform: 'win32', smokeTempDir }),
    ).not.toThrow();

    expect(() =>
      validateSmokeReadyReport(
        {
          ...validWinReport,
          trays: [{ ...validWinReport.trays[0]!, isTemplateImage: true }],
        },
        { platform: 'win32', smokeTempDir },
      ),
    ).toThrow(/non-template/i);

    expect(() =>
      validateSmokeReadyReport(
        {
          ...validWinReport,
          fullWindowCheck: { ...validWinReport.fullWindowCheck, hasShowInDockSwitch: true },
        },
        { platform: 'win32', smokeTempDir },
      ),
    ).toThrow(/Show in Dock/);

    expect(() =>
      validateSmokeReadyReport(
        {
          ...validWinReport,
          fullWindowCheck: { ...validWinReport.fullWindowCheck, hasAutoUpdateSwitch: true },
        },
        { platform: 'win32', smokeTempDir },
      ),
    ).toThrow(/Auto-Update/);
  });

  it('aggregates multi-OS release artifacts via scripts/release.mjs --aggregate-dir CLI', () => {
    const root = makeTempDir('nxrpc-release-cli-test-');
    const artifactsDir = path.join(root, 'artifacts');
    const summaryDir = path.join(root, 'summary');

    writeSampleFile(path.join(artifactsDir, 'mac', 'nxrpc-1.0.0-macos-arm64.dmg'), 'dmg-bytes');
    writeSampleFile(path.join(artifactsDir, 'mac', 'nxrpc-1.0.0-macos-arm64.zip'), 'mac-zip-bytes');
    writeSampleFile(path.join(artifactsDir, 'win-x64', 'nxrpc-1.0.0-windows-x64-setup.exe'), 'x64-exe-bytes');
    writeSampleFile(path.join(artifactsDir, 'win-x64', 'nxrpc-1.0.0-windows-x64-portable.zip'), 'x64-zip-bytes');
    writeSampleFile(path.join(artifactsDir, 'win-arm64', 'nxrpc-1.0.0-windows-arm64-setup.exe'), 'arm64-exe-bytes');
    writeSampleFile(path.join(artifactsDir, 'win-arm64', 'nxrpc-1.0.0-windows-arm64-portable.zip'), 'arm64-zip-bytes');

    execFileSync(
      process.execPath,
      [
        path.join(ROOT_DIR, 'scripts', 'release.mjs'),
        '--aggregate-dir',
        artifactsDir,
        '--out-dir',
        summaryDir,
        '--require-platforms',
        'macos,windows',
      ],
      { cwd: ROOT_DIR, stdio: 'pipe' },
    );

    const checksums = fs.readFileSync(path.join(summaryDir, 'SHA256SUMS.txt'), 'utf8');
    const notes = fs.readFileSync(path.join(summaryDir, 'RELEASE_NOTES.md'), 'utf8');
    expect(checksums.trim().split('\n')).toHaveLength(6);
    expect(checksums).toContain('nxrpc-1.0.0-macos-arm64.dmg');
    expect(checksums).toContain('nxrpc-1.0.0-windows-x64-setup.exe');
    expect(checksums).toContain('nxrpc-1.0.0-windows-arm64-setup.exe');
    expect(notes).toContain('## macOS Downloads');
    expect(notes).toContain('## Windows 11 Downloads');
    expect(notes).toContain('Gatekeeper');
    expect(notes).toContain('SmartScreen');
    expect(notes).toContain('https://nxapi-auth.fancy.org.uk/oauth/clients');
  });

  it('configures .github/workflows/release.yml with macOS + Windows x64/arm64 matrix, Inno Setup install, unified publish job, and CI fallback', () => {
    const workflowPath = path.join(ROOT_DIR, '.github', 'workflows', 'release.yml');
    const workflow = fs.readFileSync(workflowPath, 'utf8').replace(/\r\n/g, '\n');

    // Triggers, overwrite input, and CI fallback when release already exists
    expect(workflow).toContain('branches:\n      - main');
    expect(workflow).not.toContain("tags:\n      - 'v*'");
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toContain('overwrite:');
    expect(workflow).toContain('should_release');
    expect(workflow).toContain('npm run typecheck');
    expect(workflow).toContain('npm test');

    // Parallel multi-OS build matrix covering macOS (arm64 + Intel x64) and Windows x64 + arm64
    expect(workflow).toContain('macos-15');
    expect(workflow).toContain('macos-15-intel');
    expect(workflow).toContain('windows-latest');
    expect(workflow).toMatch(/arch:\s*x64/);
    expect(workflow).toMatch(/arch:\s*arm64/);
    expect(workflow).toContain('release-macos-arm64');
    expect(workflow).toContain('release-macos-x64');
    expect(workflow).toContain('release-windows-x64');
    expect(workflow).toContain('release-windows-arm64');

    // Explicit Inno Setup installation & ISCC wiring before Windows build
    expect(workflow).toContain('innosetup');
    expect(workflow).toContain('INNO_SETUP_ISCC');

    // Artifact upload covers .dmg, .zip, and -setup.exe
    expect(workflow).toContain('actions/upload-artifact@v4');
    expect(workflow).toContain('-setup.exe');
    expect(workflow).toContain('.dmg');
    expect(workflow).toContain('.zip');

    // Publish job downloads all artifacts, aggregates unified SHA256SUMS.txt + RELEASE_NOTES.md, and publishes GitHub Release
    expect(workflow).toContain('actions/download-artifact@v4');
    expect(workflow).toContain('--aggregate-dir');
    expect(workflow).toContain('--require-platforms macos,windows');
    expect(workflow).toContain('SHA256SUMS.txt');
    expect(workflow).toContain('RELEASE_NOTES.md');
    expect(workflow).toContain('gh release create');
    expect(workflow).toContain('gh release upload');
  });

  it('keeps package.json at a valid semver version aligned with NXRPC_USER_AGENT and cross-platform description', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')) as {
      version: string;
      description: string;
    };
    const constantsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/shared/constants.ts'), 'utf8');
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(constantsSrc).toContain(`nxrpc/${pkg.version}`);
    expect(pkg.description).toMatch(/macOS/i);
    expect(pkg.description).toMatch(/Windows/i);
  });

  it('verifies expected macOS and Windows artifact filenames against SHA256SUMS.txt and RELEASE_NOTES.md', () => {
    expect(
      getExpectedArtifactFilenames({ version: '1.3.1', platform: 'darwin', arches: ['arm64'] }),
    ).toEqual(['nxrpc-1.3.1-macos-arm64.dmg', 'nxrpc-1.3.1-macos-arm64.zip']);
    expect(
      getExpectedArtifactFilenames({ version: '1.3.1', platform: 'win32', arches: ['x64', 'arm64'] }),
    ).toEqual([
      'nxrpc-1.3.1-windows-x64-setup.exe',
      'nxrpc-1.3.1-windows-x64-portable.zip',
      'nxrpc-1.3.1-windows-arm64-setup.exe',
      'nxrpc-1.3.1-windows-arm64-portable.zip',
    ]);

    const root = makeTempDir('nxrpc-verify-pkg-test-');
    const makeDir = path.join(root, 'make');
    writeSampleFile(path.join(makeDir, 'dmg', 'arm64', 'nxrpc-1.3.1-macos-arm64.dmg'), 'dmg');
    writeSampleFile(path.join(makeDir, 'zip', 'darwin', 'arm64', 'nxrpc-1.3.1-macos-arm64.zip'), 'zip');

    const artifacts = discoverReleaseArtifacts(makeDir);
    const expectedFilenames = getExpectedArtifactFilenames({
      version: '1.3.1',
      platform: 'darwin',
      arches: ['arm64'],
    });
    const summary = writeReleaseSummary({ tag: 'v1.3.1', artifacts, outDir: makeDir });
    const checksumsContent = fs.readFileSync(summary.checksumsPath, 'utf8');
    const releaseNotesContent = fs.readFileSync(summary.releaseNotesPath, 'utf8');

    expect(() =>
      verifyPackagingSummary({
        expectedFilenames,
        artifacts,
        checksumsContent,
        releaseNotesContent,
      }),
    ).not.toThrow();

    expect(() =>
      verifyPackagingSummary({
        expectedFilenames: [...expectedFilenames, 'nxrpc-1.3.1-macos-x64.dmg'],
        artifacts,
        checksumsContent,
        releaseNotesContent,
      }),
    ).toThrow(/nxrpc-1\.3\.1-macos-x64\.dmg/);

    expect(() =>
      verifyPackagingSummary({
        expectedFilenames,
        artifacts,
        checksumsContent: checksumsContent.replace(/[0-9a-f]{64}/, '0'.repeat(64)),
        releaseNotesContent,
      }),
    ).toThrow(/SHA256SUMS\.txt/);
  });
});
