import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function normalizePathForComparison(filePath, platform) {
  const resolved = path.resolve(filePath);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

const PACKAGED_APP_LAYOUTS = {
  darwin: {
    prefix: 'nxrpc-darwin-',
    artifactLabel: 'nxrpc.app',
    resolvePaths: (entryDir) => {
      const appPath = path.join(entryDir, 'nxrpc.app');
      return { appPath, binaryPath: path.join(appPath, 'Contents', 'MacOS', 'nxrpc') };
    },
  },
  win32: {
    prefix: 'nxrpc-win32-',
    artifactLabel: 'nxrpc.exe',
    resolvePaths: (entryDir) => ({
      appPath: entryDir,
      binaryPath: path.join(entryDir, 'nxrpc.exe'),
    }),
  },
};

export function findPackagedApp(outDir, platform = process.platform, arch = process.arch) {
  if (!fs.existsSync(outDir)) {
    throw new Error(`Packaged output directory not found at ${outDir}. Run "npm run package" first.`);
  }

  const layout = PACKAGED_APP_LAYOUTS[platform];
  if (!layout) {
    throw new Error(`Unsupported platform for packaged smoke verification: ${platform}`);
  }

  const entries = fs
    .readdirSync(outDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory());

  const preferredName = `${layout.prefix}${arch}`;
  const ordered = [
    ...entries.filter((entry) => entry.name === preferredName),
    ...entries.filter(
      (entry) => entry.name.startsWith(layout.prefix) && entry.name !== preferredName,
    ),
  ];

  for (const entry of ordered) {
    const { appPath, binaryPath } = layout.resolvePaths(path.join(outDir, entry.name));
    if (fs.existsSync(binaryPath)) {
      return { platform, appPath, binaryPath };
    }
  }

  throw new Error(
    `No packaged ${layout.artifactLabel} found under ${outDir}. Run "npm run package" first.`,
  );
}

export function validateSmokeReadyReport(readyReport, { platform, smokeTempDir }) {
  assert.equal(readyReport.isPackaged, true, 'Packaged bundle must report app.isPackaged === true');
  assert.equal(readyReport.platform, platform, `Smoke report platform must match ${platform}`);
  assert.equal(
    normalizePathForComparison(readyReport.userDataPath, platform),
    normalizePathForComparison(smokeTempDir, platform),
    'Smoke mode must use isolated temp userData dir',
  );

  // Verify sandbox: true, contextIsolation: true, nodeIntegration: false on every BrowserWindow
  assert.equal(readyReport.windows.length, 2, 'Expected full and popover BrowserWindows');
  for (const win of readyReport.windows) {
    assert.equal(win.sandbox, true, `${win.kind} BrowserWindow must enforce sandbox: true`);
    assert.equal(
      win.contextIsolation,
      true,
      `${win.kind} BrowserWindow must enforce contextIsolation: true`,
    );
    assert.equal(
      win.nodeIntegration,
      false,
      `${win.kind} BrowserWindow must enforce nodeIntegration: false`,
    );
    const expectedInitialVisible = win.kind === 'full';
    assert.equal(
      win.initialVisible,
      expectedInitialVisible,
      expectedInitialVisible
        ? 'Full Window must open automatically on unauthenticated boot'
        : `${win.kind} window must stay hidden on boot`,
    );
  }

  assert.ok(readyReport.tabMetrics.length >= 2, 'Expected OS process metrics for both renderers');
  for (const metric of readyReport.tabMetrics) {
    assert.equal(metric.sandboxed, true, `Renderer pid ${metric.pid} must be OS-sandboxed`);
  }

  // Verify OS-appropriate tray icon registration
  assert.equal(readyReport.trays.length, 1, 'Expected one tray icon registered');
  if (platform === 'darwin') {
    assert.equal(readyReport.trays[0].isTemplateImage, true, 'Tray icon must be a macOS template image');
    assert.deepEqual(readyReport.trays[0].representations, [
      { width: 18, height: 18, scaleFactor: 1, isPng: true },
      { width: 36, height: 36, scaleFactor: 2, isPng: true },
    ]);
  } else if (platform === 'win32') {
    assert.equal(
      readyReport.trays[0].isTemplateImage,
      false,
      'Tray icon must be a non-template theme-aware image on Windows',
    );
    assert.deepEqual(readyReport.trays[0].representations, [
      { width: 16, height: 16, scaleFactor: 1, isPng: true },
      { width: 24, height: 24, scaleFactor: 1.5, isPng: true },
      { width: 32, height: 32, scaleFactor: 2, isPng: true },
    ]);
  }

  // Verify real contextBridge API (window.nxrpc) inside Full Window renderer
  const fw = readyReport.fullWindowCheck;
  assert.equal(fw.hasProcess, false, 'Full Window must not expose Node process');
  assert.equal(fw.hasRequire, false, 'Full Window must not expose Node require');
  assert.equal(fw.hasBridge, true, 'Full Window must expose window.nxrpc contextBridge API');
  assert.equal(fw.hasPreviewStubBridge, false, 'Full Window must not expose Preview Mode Stub bridge');
  assert.equal(fw.initialPlatform, platform, `Full Window shell state must report platform "${platform}"`);
  assert.equal(fw.renderedPlatform, platform, `Full Window DOM must render data-platform="${platform}"`);
  assert.equal(fw.initialAuthStatus, 'unauthenticated');
  assert.equal(fw.initialPreviewMode, 'idle');
  assert.equal(fw.initialGameName, null);
  assert.equal(fw.initialGracePeriodSec, 180);
  assert.equal(fw.initialAutoUpdate, true);
  assert.equal(fw.initialUpdateStatus, 'idle');
  assert.equal(fw.updatedPublishRpc, false);
  assert.equal(fw.updatedShowInDock, true);
  assert.equal(fw.updatedAutoUpdate, false);
  assert.equal(fw.updatedPreviewMode, 'paused');
  assert.equal(fw.gracePeriodAfterUpdate, 120);
  assert.equal(fw.restoredShowInDock, false);
  assert.equal(fw.restoredAutoUpdate, true);
  assert.equal(fw.hasShowInDockSwitch, false, 'Unauthenticated Guided Setup must hide Show in Dock toggle');
  assert.equal(fw.hasLaunchAtLoginSwitch, false, 'Unauthenticated Guided Setup must hide Launch at Login toggle');
  assert.equal(fw.hasAutoUpdateSwitch, false, 'Unauthenticated Guided Setup must hide Auto-Update toggle');
  assert.equal(fw.hasExpectedText, true, 'Full Window UI must render Guided Setup on unauthenticated boot');
  assert.equal(fw.leaksPlaytime, false, 'Full Window must never expose playtime fields');

  // Verify Popover renderer
  const pv = readyReport.popoverCheck;
  assert.equal(pv.hasProcess, false, 'Popover must not expose Node process');
  assert.equal(pv.hasRequire, false, 'Popover must not expose Node require');
  assert.equal(pv.hasBridge, true, 'Popover must expose window.nxrpc contextBridge API');
  assert.equal(pv.gracePeriodSec, 180, 'Popover must receive updated shell state over real IPC');
  assert.equal(pv.hasDockSwitchInPopover, false, 'Popover must not display Show in Dock switch');
  assert.equal(pv.hasLaunchSwitchInPopover, false, 'Popover must not display Launch at Login switch');
  assert.equal(pv.hasAutoUpdateSwitchInPopover, false, 'Popover must not display Auto-Update switch');
}
