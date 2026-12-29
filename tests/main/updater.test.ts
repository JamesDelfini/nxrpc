import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../../src/main/appRuntime';
import { SettingsStore } from '../../src/main/settingsStore';
import {
  INITIAL_UPDATE_CHECK_DELAY_MS,
  UPDATE_CHECK_INTERVAL_MS,
  createUpdateController,
} from '../../src/main/updateController';
import {
  buildMacSwapScript,
  buildWindowsInnoInstallScript,
  buildWindowsPortableSwapScript,
  detectWindowsInstallKind,
  isMacAppNonReplaceablePath,
  quotePosixArg,
  quotePowerShellArg,
  resolveMacAppBundlePath,
} from '../../src/main/updateInstaller';
import {
  compareStableSemver,
  isAllowedGitHubHttpsUrl,
  isNewerStableVersion,
  isSafeAssetFilename,
  parseLatestRelease,
  parseSha256Sums,
  selectReleaseAsset,
} from '../../src/main/updateLogic';
import { IPC_CHANNELS } from '../../src/shared/ipc';
import { createRuntimeTestHarness } from './helpers/runtimeHarness';

const tempDirs: string[] = [];
const activeRuntimes: AppRuntime[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function makeReleaseJson(version: string, assets: Array<{ name: string; url?: string; size?: number }>) {
  return {
    tag_name: `v${version}`,
    html_url: `https://github.com/JamesDelfini/nxrpc/releases/tag/v${version}`,
    draft: false,
    prerelease: false,
    assets: assets.map((asset) => ({
      name: asset.name,
      browser_download_url:
        asset.url ??
        `https://github.com/JamesDelfini/nxrpc/releases/download/v${version}/${asset.name}`,
      ...(asset.size !== undefined ? { size: asset.size } : {}),
    })),
  };
}

afterEach(() => {
  for (const rt of activeRuntimes.splice(0)) {
    rt.quit();
  }
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('updateLogic: semver, allowlist, SHA256SUMS, and asset selection', () => {
  it('compares strict stable semver and ignores prereleases or invalid tags', () => {
    expect(compareStableSemver('1.4.0', '1.3.1')).toBeGreaterThan(0);
    expect(compareStableSemver('v1.3.1', '1.3.1')).toBe(0);
    expect(compareStableSemver('1.3.0', '1.3.1')).toBeLessThan(0);
    expect(compareStableSemver('1.4.0-beta.1', '1.3.1')).toBeNull();
    expect(isNewerStableVersion('v1.4.0', '1.3.1')).toBe(true);
    expect(isNewerStableVersion('v1.3.1', '1.3.1')).toBe(false);
    expect(isNewerStableVersion('v2.0.0-rc.1', '1.3.1')).toBe(false);
  });

  it('enforces HTTPS GitHub hosts, rejects traversal filenames, and parses SHA256SUMS.txt', () => {
    expect(isAllowedGitHubHttpsUrl('https://api.github.com/repos/JamesDelfini/nxrpc/releases/latest')).toBe(true);
    expect(isAllowedGitHubHttpsUrl('https://github.com/JamesDelfini/nxrpc/releases/download/v1.4.0/a.zip')).toBe(true);
    expect(isAllowedGitHubHttpsUrl('https://objects.githubusercontent.com/foo/bar')).toBe(true);
    expect(isAllowedGitHubHttpsUrl('http://github.com/JamesDelfini/nxrpc')).toBe(false);
    expect(isAllowedGitHubHttpsUrl('https://evil.example/nxrpc.zip')).toBe(false);
    expect(isAllowedGitHubHttpsUrl('https://user:pass@github.com/a')).toBe(false);

    expect(isSafeAssetFilename('nxrpc-1.4.0-macos-arm64.zip')).toBe(true);
    expect(isSafeAssetFilename('../evil.zip')).toBe(false);
    expect(isSafeAssetFilename('sub/evil.zip')).toBe(false);
    expect(isSafeAssetFilename('sub\\evil.zip')).toBe(false);

    const h1 = sha256('one');
    const h2 = sha256('two');
    const parsed = parseSha256Sums(`${h1}  nxrpc-1.4.0-macos-arm64.zip\n${h2} *nxrpc-1.4.0-windows-x64-setup.exe\ninvalid\n`);
    expect(parsed.get('nxrpc-1.4.0-macos-arm64.zip')).toBe(h1);
    expect(parsed.get('nxrpc-1.4.0-windows-x64-setup.exe')).toBe(h2);
    expect(parsed.size).toBe(2);

    expect(parseLatestRelease({ draft: true, tag_name: 'v1.4.0', html_url: 'https://github.com/x' })).toBeNull();
    expect(parseLatestRelease({ prerelease: true, tag_name: 'v1.4.0', html_url: 'https://github.com/x' })).toBeNull();
  });

  it('matches new macos/windows asset names first, falls back to legacy names, and respects preferDmg & portable mode', () => {
    const newAssets = makeReleaseJson('1.4.0', [
      { name: 'nxrpc-1.4.0-macos-arm64.dmg' },
      { name: 'nxrpc-1.4.0-macos-arm64.zip' },
      { name: 'nxrpc-1.4.0-windows-x64-setup.exe' },
      { name: 'nxrpc-1.4.0-windows-x64-portable.zip' },
      { name: 'SHA256SUMS.txt' },
    ]).assets;

    expect(selectReleaseAsset(newAssets, { platform: 'darwin', arch: 'arm64', version: '1.4.0' })?.asset.name).toBe(
      'nxrpc-1.4.0-macos-arm64.zip',
    );
    expect(
      selectReleaseAsset(newAssets, { platform: 'darwin', arch: 'arm64', version: '1.4.0', preferDmg: true })?.asset.name,
    ).toBe('nxrpc-1.4.0-macos-arm64.dmg');
    expect(
      selectReleaseAsset(newAssets, {
        platform: 'win32',
        arch: 'x64',
        version: '1.4.0',
        windowsInstallKind: 'inno-setup',
      })?.asset.name,
    ).toBe('nxrpc-1.4.0-windows-x64-setup.exe');
    expect(
      selectReleaseAsset(newAssets, {
        platform: 'win32',
        arch: 'x64',
        version: '1.4.0',
        windowsInstallKind: 'portable',
      })?.asset.name,
    ).toBe('nxrpc-1.4.0-windows-x64-portable.zip');
    expect(selectReleaseAsset(newAssets, { platform: 'darwin', arch: 'x64', version: '1.4.0' })).toBeNull();

    const legacyAssets = makeReleaseJson('1.4.0', [
      { name: 'nxrpc-darwin-arm64-1.4.0.zip' },
      { name: 'nxrpc-1.4.0-x64-setup.exe' },
      { name: 'nxrpc-win32-x64-1.4.0.zip' },
      { name: 'SHA256SUMS.txt' },
    ]).assets;

    expect(selectReleaseAsset(legacyAssets, { platform: 'darwin', arch: 'arm64', version: '1.4.0' })?.asset.name).toBe(
      'nxrpc-darwin-arm64-1.4.0.zip',
    );
    expect(
      selectReleaseAsset(legacyAssets, {
        platform: 'win32',
        arch: 'x64',
        version: '1.4.0',
        windowsInstallKind: 'portable',
      })?.asset.name,
    ).toBe('nxrpc-win32-x64-1.4.0.zip');
  });
});

describe('updateInstaller: bundle detection, install kind, and helper scripts', () => {
  it('resolves macOS bundles, detects translocated/DMG paths, and detects Windows Inno Setup vs portable', () => {
    expect(resolveMacAppBundlePath('/Applications/nxrpc.app/Contents/MacOS/nxrpc')).toBe('/Applications/nxrpc.app');
    expect(resolveMacAppBundlePath('/usr/local/bin/nxrpc')).toBeNull();
    expect(isMacAppNonReplaceablePath('/private/var/folders/x/AppTranslocation/ABC/d/nxrpc.app')).toBe(true);
    expect(isMacAppNonReplaceablePath('/Volumes/nxrpc/nxrpc.app')).toBe(true);
    expect(isMacAppNonReplaceablePath('/Applications/nxrpc.app')).toBe(false);

    expect(
      detectWindowsInstallKind(
        'C:\\Users\\a\\AppData\\Local\\Programs\\nxrpc\\nxrpc.exe',
        (candidate) => candidate.toLowerCase().endsWith('unins000.exe'),
      ),
    ).toBe('inno-setup');
    expect(
      detectWindowsInstallKind('D:\\Portable\\nxrpc\\nxrpc.exe', () => false),
    ).toBe('portable');
  });

  it('escapes paths safely and generates rollback-capable scripts for macOS and Windows', () => {
    expect(quotePosixArg("/tmp/it's here")).toBe("'/tmp/it'\\''s here'");
    expect(quotePowerShellArg("C:\\it's\\here")).toBe("'C:\\it''s\\here'");

    const macScript = buildMacSwapScript({
      pid: 99,
      appPath: "/Applications/Bob's/nxrpc.app",
      archivePath: '/tmp/updates/nxrpc.zip',
      stagedMetaPath: '/tmp/updates/staged.json',
      relaunch: true,
    });
    expect(macScript).toContain('/usr/bin/ditto -x -k');
    expect(macScript).toContain("APP_PATH='/Applications/Bob'\\''s/nxrpc.app'");
    expect(macScript).toContain('mv "$BACKUP_PATH" "$APP_PATH"');
    expect(macScript).toContain('RELAUNCH=1');
    expect(macScript).toContain('/usr/bin/open "$APP_PATH"');

    const innoScript = buildWindowsInnoInstallScript({
      pid: 100,
      installerPath: "C:\\Bob's\\setup.exe",
      exePath: 'C:\\Programs\\nxrpc\\nxrpc.exe',
      stagedMetaPath: 'C:\\updates\\staged.json',
      relaunch: false,
    });
    expect(innoScript).toContain("installerPath = 'C:\\Bob''s\\setup.exe'");
    expect(innoScript).toContain('/VERYSILENT');
    expect(innoScript).toContain('/SUPPRESSMSGBOXES');
    expect(innoScript).toContain('$relaunch = $false');

    const portableScript = buildWindowsPortableSwapScript({
      pid: 101,
      appDir: 'D:\\Portable\\nxrpc',
      archivePath: 'C:\\updates\\portable.zip',
      exePath: 'D:\\Portable\\nxrpc\\nxrpc.exe',
      stagedMetaPath: 'C:\\updates\\staged.json',
      relaunch: true,
    });
    expect(portableScript).toContain('Expand-Archive');
    expect(portableScript).toContain('Move-Item -LiteralPath $backupDir -Destination $appDir');
    expect(portableScript).toContain('$relaunch = $true');
  });
});

describe('SettingsStore & UpdateController integration', () => {
  it('defaults autoUpdate to true, omits true on disk, and persists false when turned off', async () => {
    const dir = makeTempDir('nxrpc-autoupdate-settings-');
    const store = new SettingsStore(dir);

    expect((await store.load()).autoUpdate).toBe(true);

    await store.update({ autoUpdate: true });
    const rawDefault = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>;
    expect('autoUpdate' in rawDefault).toBe(false);

    await store.update({ autoUpdate: false });
    const rawDisabled = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>;
    expect(rawDisabled.autoUpdate).toBe(false);
    expect((await store.load()).autoUpdate).toBe(false);
  });

  it('auto-downloads, verifies SHA-256, notifies once, applies on quit without relaunch, and relaunches on explicit Restart & Update', async () => {
    const dataDir = makeTempDir('nxrpc-updater-mac-');
    const fakeAppsDir = makeTempDir('nxrpc-fake-apps-');
    const fakeExecPath = path.join(fakeAppsDir, 'nxrpc.app', 'Contents', 'MacOS', 'nxrpc');
    const archiveBytes = Buffer.from('fake-macos-zip-payload-v140');
    const archiveHash = sha256(archiveBytes);

    let etagHeaderSeen: string | null = null;
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/releases/latest')) {
        etagHeaderSeen = new Headers(init?.headers).get('if-none-match');
        return new Response(
          JSON.stringify(
            makeReleaseJson('1.4.0', [
              { name: 'nxrpc-1.4.0-macos-arm64.zip', size: archiveBytes.length },
              { name: 'SHA256SUMS.txt' },
            ]),
          ),
          { status: 200, headers: { etag: '"etag-v140"' } },
        );
      }
      if (url.endsWith('nxrpc-1.4.0-macos-arm64.zip')) {
        return new Response(archiveBytes, {
          status: 200,
          headers: { 'content-length': String(archiveBytes.length) },
        });
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${archiveHash}  nxrpc-1.4.0-macos-arm64.zip\n`, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const harness = createRuntimeTestHarness({
      platform: 'darwin',
      arch: 'arm64',
      appVersion: '1.3.1',
      executablePath: fakeExecPath,
      isPackaged: true,
      dataDir,
      fetchImpl: fetchFn,
    });

    let quitCalls = 0;
    const controller = createUpdateController({
      host: harness.host,
      dataDir,
      fetchFn,
      getAutoUpdate: () => true,
      onStateChanged: () => {},
      onOpenFullWindow: () => {},
      onQuit: () => {
        quitCalls += 1;
      },
    });

    const checked = await controller.checkForUpdates({ manual: false });
    expect(checked.status).toBe('ready');
    expect(checked.latestVersion).toBe('1.4.0');
    expect(checked.assetName).toBe('nxrpc-1.4.0-macos-arm64.zip');
    expect(harness.notifications).toHaveLength(1);
    expect(harness.notifications[0]!.title).toContain('1.4.0');

    await controller.checkForUpdates({ manual: false });
    expect(etagHeaderSeen).toBe('"etag-v140"');
    expect(harness.notifications).toHaveLength(1);

    await controller.installUpdate();
    expect(quitCalls).toBe(1);
    expect(harness.spawnedHelpers).toHaveLength(1);
    const script1 = fs.readFileSync(harness.spawnedHelpers[0]!.args[0]!, 'utf8');
    expect(script1).toContain('RELAUNCH=1');
    fs.rmSync(harness.spawnedHelpers[0]!.args[0]!, { force: true });

    const controller2 = createUpdateController({
      host: harness.host,
      dataDir,
      fetchFn,
      getAutoUpdate: () => true,
      onStateChanged: () => {},
      onOpenFullWindow: () => {},
      onQuit: () => {},
    });
    await controller2.init();
    expect(controller2.getState().status).toBe('ready');
    controller2.applyStagedOnQuitIfEligible();
    expect(harness.spawnedHelpers).toHaveLength(2);
    const script2 = fs.readFileSync(harness.spawnedHelpers[1]!.args[0]!, 'utf8');
    expect(script2).toContain('RELAUNCH=0');
    fs.rmSync(harness.spawnedHelpers[1]!.args[0]!, { force: true });
    controller.dispose();
    controller2.dispose();
  });

  it('rejects checksum mismatches, deletes .part files, stays quiet on background error, and surfaces manual error', async () => {
    const dataDir = makeTempDir('nxrpc-updater-bad-hash-');
    const fakeAppsDir = makeTempDir('nxrpc-fake-apps-');
    const fakeExecPath = path.join(fakeAppsDir, 'nxrpc.app', 'Contents', 'MacOS', 'nxrpc');
    const archiveBytes = Buffer.from('corrupted-zip');

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/releases/latest')) {
        return new Response(
          JSON.stringify(
            makeReleaseJson('1.4.0', [
              { name: 'nxrpc-1.4.0-macos-arm64.zip' },
              { name: 'SHA256SUMS.txt' },
            ]),
          ),
          { status: 200 },
        );
      }
      if (url.endsWith('nxrpc-1.4.0-macos-arm64.zip')) {
        return new Response(archiveBytes, { status: 200 });
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${sha256('different-bytes')}  nxrpc-1.4.0-macos-arm64.zip\n`, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const harness = createRuntimeTestHarness({
      platform: 'darwin',
      arch: 'arm64',
      appVersion: '1.3.1',
      executablePath: fakeExecPath,
      isPackaged: true,
      dataDir,
      fetchImpl: fetchFn,
    });

    const controller = createUpdateController({
      host: harness.host,
      dataDir,
      fetchFn,
      getAutoUpdate: () => true,
      onStateChanged: () => {},
      onOpenFullWindow: () => {},
      onQuit: () => {},
    });

    const bgState = await controller.checkForUpdates({ manual: false });
    expect(bgState.status).toBe('available');
    expect(bgState.errorMessage).toBeNull();
    expect(fs.existsSync(path.join(dataDir, 'updates', 'nxrpc-1.4.0-macos-arm64.zip.part'))).toBe(false);

    const manualState = await controller.downloadUpdate({ manual: true });
    expect(manualState.status).toBe('error');
    expect(manualState.errorMessage).toMatch(/SHA-256 checksum mismatch/i);
    controller.dispose();
  });

  it('refuses redirects to non-GitHub or HTTP URLs and cleans stale staged updates on startup', async () => {
    const dataDir = makeTempDir('nxrpc-updater-redirect-');
    const updatesDir = path.join(dataDir, 'updates');
    fs.mkdirSync(updatesDir, { recursive: true });
    const staleFile = path.join(updatesDir, 'nxrpc-1.3.0-macos-arm64.zip');
    fs.writeFileSync(staleFile, 'old');
    fs.writeFileSync(
      path.join(updatesDir, 'staged.json'),
      JSON.stringify({
        version: '1.3.0',
        assetName: 'nxrpc-1.3.0-macos-arm64.zip',
        assetKind: 'zip',
        sha256: sha256('old'),
        releaseUrl: 'https://github.com/JamesDelfini/nxrpc/releases/tag/v1.3.0',
        filePath: staleFile,
        manualActionOnly: false,
      }),
    );

    const fetchFn = vi.fn(async () =>
      new Response('', { status: 302, headers: { location: 'https://evil.example/payload.zip' } }),
    );

    const harness = createRuntimeTestHarness({
      platform: 'darwin',
      appVersion: '1.3.1',
      isPackaged: true,
      dataDir,
      fetchImpl: fetchFn,
    });
    const controller = createUpdateController({
      host: harness.host,
      dataDir,
      fetchFn,
      getAutoUpdate: () => true,
      onStateChanged: () => {},
      onOpenFullWindow: () => {},
      onQuit: () => {},
    });
    await controller.init();
    expect(fs.existsSync(updatesDir)).toBe(false);

    const errState = await controller.checkForUpdates({ manual: true });
    expect(errState.status).toBe('error');
    expect(errState.errorMessage).toMatch(/disallowed URL/i);
    controller.dispose();
  });

  it('wires autoUpdate=false behavior, 15s/6h timers, dismiss, and tray menu switching inside createAppRuntime', async () => {
    const realSetTimeout = globalThis.setTimeout;
    const realNow = Date.now;
    const waitForRealCondition = async (predicate: () => boolean, timeoutMs = 2000) => {
      const deadline = realNow() + timeoutMs;
      while (!predicate() && realNow() < deadline) {
        await new Promise<void>((resolve) => {
          realSetTimeout(resolve, 10);
        });
      }
    };

    vi.useFakeTimers();
    const dataDir = makeTempDir('nxrpc-updater-runtime-');
    const fakeAppsDir = makeTempDir('nxrpc-fake-apps-');
    const fakeExecPath = path.join(fakeAppsDir, 'nxrpc.app', 'Contents', 'MacOS', 'nxrpc');
    const archiveBytes = Buffer.from('runtime-zip-v140');
    const archiveHash = sha256(archiveBytes);
    let latestCalls = 0;
    let downloadCalls = 0;

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/releases/latest')) {
        latestCalls += 1;
        return new Response(
          JSON.stringify(
            makeReleaseJson('1.4.0', [
              { name: 'nxrpc-1.4.0-macos-arm64.zip' },
              { name: 'SHA256SUMS.txt' },
            ]),
          ),
          { status: 200 },
        );
      }
      if (url.endsWith('nxrpc-1.4.0-macos-arm64.zip')) {
        downloadCalls += 1;
        return new Response(archiveBytes, { status: 200 });
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${archiveHash}  nxrpc-1.4.0-macos-arm64.zip\n`, { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createRuntimeTestHarness({
      platform: 'darwin',
      arch: 'arm64',
      appVersion: '1.3.1',
      executablePath: fakeExecPath,
      isPackaged: true,
      dataDir,
      fetchImpl: fetchFn,
    });

    const runtime = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: dataDir,
      fetch: fetchFn,
    }))!;
    activeRuntimes.push(runtime);

    expect(runtime.getState().settings.autoUpdate).toBe(true);
    await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { autoUpdate: false });
    expect(runtime.getState().settings.autoUpdate).toBe(false);

    await vi.advanceTimersByTimeAsync(INITIAL_UPDATE_CHECK_DELAY_MS);
    await waitForRealCondition(() => runtime.getState().update.status === 'available');
    expect(latestCalls).toBe(1);
    expect(downloadCalls).toBe(0);
    expect(runtime.getState().update.status).toBe('available');

    const downloaded = await harness.invoke(IPC_CHANNELS.DOWNLOAD_UPDATE);
    expect(downloaded.update.status).toBe('ready');
    expect(downloadCalls).toBe(1);

    const dismissed = await harness.invoke(IPC_CHANNELS.DISMISS_UPDATE);
    expect(dismissed.update.dismissedVersion).toBe('1.4.0');

    const tray = harness.createdTrays[0]!;
    tray.triggerRightClick();
    const labels = tray.poppedMenus.at(-1)!.map((item) => ('label' in item ? item.label : '---'));
    expect(labels).toContain('Restart & Update (v1.4.0)');

    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS);
    await waitForRealCondition(() => latestCalls >= 2);
    expect(latestCalls).toBe(2);

    runtime.quit();
    expect(harness.spawnedHelpers).toHaveLength(0);
  });

  it('skips automatic background checks when unpackaged or in smoke mode', async () => {
    vi.useFakeTimers();
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 }));
    const harness = createRuntimeTestHarness({
      platform: 'darwin',
      appVersion: '1.3.1',
      isPackaged: false,
      fetchImpl: fetchFn,
    });
    tempDirs.push(harness.dataDir);
    const runtime = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: fetchFn,
    }))!;
    activeRuntimes.push(runtime);

    await vi.advanceTimersByTimeAsync(INITIAL_UPDATE_CHECK_DELAY_MS + UPDATE_CHECK_INTERVAL_MS);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('falls back to manual DMG openPath on translocated macOS builds', async () => {
    const dataDir = makeTempDir('nxrpc-updater-translocated-');
    const dmgBytes = Buffer.from('fake-dmg-v140');
    const dmgHash = sha256(dmgBytes);
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/releases/latest')) {
        return new Response(
          JSON.stringify(
            makeReleaseJson('1.4.0', [
              { name: 'nxrpc-1.4.0-macos-arm64.dmg' },
              { name: 'nxrpc-1.4.0-macos-arm64.zip' },
              { name: 'SHA256SUMS.txt' },
            ]),
          ),
          { status: 200 },
        );
      }
      if (url.endsWith('nxrpc-1.4.0-macos-arm64.dmg')) {
        return new Response(dmgBytes, { status: 200 });
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${dmgHash}  nxrpc-1.4.0-macos-arm64.dmg\n`, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const harness = createRuntimeTestHarness({
      platform: 'darwin',
      arch: 'arm64',
      appVersion: '1.3.1',
      executablePath: '/private/var/folders/ab/AppTranslocation/1234/d/nxrpc.app/Contents/MacOS/nxrpc',
      isPackaged: true,
      dataDir,
      fetchImpl: fetchFn,
    });
    const controller = createUpdateController({
      host: harness.host,
      dataDir,
      fetchFn,
      getAutoUpdate: () => true,
      onStateChanged: () => {},
      onOpenFullWindow: () => {},
      onQuit: () => {},
    });

    const state = await controller.checkForUpdates({ manual: false });
    expect(state.status).toBe('ready');
    expect(state.assetKind).toBe('dmg');
    expect(state.manualActionOnly).toBe(true);

    await controller.installUpdate();
    expect(harness.openedPaths).toHaveLength(1);
    expect(harness.openedPaths[0]).toContain('nxrpc-1.4.0-macos-arm64.dmg');
    expect(harness.spawnedHelpers).toHaveLength(0);
    controller.dispose();
  });

  it('formats offline fetch failures and timeouts into readable messages', async () => {
    const dataDir = makeTempDir('nxrpc-updater-offline-');
    const fetchFn = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const harness = createRuntimeTestHarness({
      platform: 'darwin',
      appVersion: '1.3.1',
      isPackaged: true,
      dataDir,
      fetchImpl: fetchFn,
    });
    const controller = createUpdateController({
      host: harness.host,
      dataDir,
      fetchFn,
      getAutoUpdate: () => true,
      onStateChanged: () => {},
      onOpenFullWindow: () => {},
      onQuit: () => {},
    });

    const offlineState = await controller.checkForUpdates({ manual: true });
    expect(offlineState.status).toBe('error');
    expect(offlineState.errorMessage).toBe(
      'Unable to reach GitHub. Check your internet connection and try again.',
    );

    fetchFn.mockRejectedValueOnce(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    const timeoutState = await controller.checkForUpdates({ manual: true });
    expect(timeoutState.status).toBe('error');
    expect(timeoutState.errorMessage).toBe(
      'The request timed out while contacting GitHub. Check your internet connection and try again.',
    );
    controller.dispose();
  });
});
