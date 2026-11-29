import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT_DIR, 'out');

function findPackagedMacApp() {
  if (!fs.existsSync(OUT_DIR)) {
    throw new Error(`Packaged output directory not found at ${OUT_DIR}. Run "npm run package" first.`);
  }
  const entries = fs.readdirSync(OUT_DIR, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('nxrpc-darwin-')) continue;
    const appPath = path.join(OUT_DIR, entry.name, 'nxrpc.app');
    const binaryPath = path.join(appPath, 'Contents', 'MacOS', 'nxrpc');
    if (fs.existsSync(binaryPath)) {
      return { appPath, binaryPath };
    }
  }
  throw new Error(`No packaged nxrpc.app found under ${OUT_DIR}. Run "npm run package" first.`);
}

async function waitForCondition(predicate, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = predicate();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${description}`);
}

function readJsonIfPresent(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function waitForExit(child, label, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} did not exit within ${timeoutMs}ms`));
    }, timeoutMs);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function main() {
  const { appPath, binaryPath } = findPackagedMacApp();

  // 1. Verify macOS code signature and Hardened Runtime entitlements on packaged .app bundle
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], {
    stdio: 'pipe',
  });
  const entitlementsOutput = execFileSync(
    'codesign',
    ['--display', '--entitlements', ':-', appPath],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  assert.ok(
    entitlementsOutput.includes('com.apple.security.cs.allow-jit'),
    'Packaged app must carry com.apple.security.cs.allow-jit entitlement',
  );
  assert.ok(
    entitlementsOutput.includes('com.apple.security.cs.allow-unsigned-executable-memory'),
    'Packaged app must carry com.apple.security.cs.allow-unsigned-executable-memory entitlement',
  );
  assert.ok(
    !entitlementsOutput.includes('com.apple.security.app-sandbox'),
    'Packaged app must not enable com.apple.security.app-sandbox',
  );

  // 2. Launch packaged .app in isolated smoke mode with temp userData directory
  const smokeTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nxrpc-smoke-'));
  const reportPath = path.join(smokeTempDir, 'smoke-report.json');
  const quitFlagPath = `${reportPath}.quit`;
  let primaryChild = null;

  try {
    const primaryLogs = [];
    let primaryExitInfo = null;
    primaryChild = spawn(binaryPath, [], {
      env: {
        ...process.env,
        NXRPC_SMOKE: '1',
        NXRPC_USER_DATA_DIR: smokeTempDir,
        NXRPC_SMOKE_REPORT: reportPath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    primaryChild.stdout.on('data', (chunk) => primaryLogs.push(chunk.toString('utf8')));
    primaryChild.stderr.on('data', (chunk) => primaryLogs.push(chunk.toString('utf8')));
    primaryChild.once('exit', (code, signal) => {
      primaryExitInfo = { code, signal };
    });

    const readyReport = await waitForCondition(() => {
      if (primaryExitInfo) {
        throw new Error(
          `Packaged app exited prematurely (${JSON.stringify(primaryExitInfo)}): ${primaryLogs.join('')}`,
        );
      }
      const report = readJsonIfPresent(reportPath);
      return report && report.phase === 'ready' ? report : null;
    }, 20_000, `packaged app readiness report (logs: ${primaryLogs.join('')})`);

    assert.equal(readyReport.isPackaged, true, 'Packaged bundle must report app.isPackaged === true');
    assert.equal(readyReport.userDataPath, smokeTempDir, 'Smoke mode must use isolated temp userData dir');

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
      assert.equal(win.initialVisible, false, `${win.kind} window must stay hidden on boot`);
    }
    assert.ok(readyReport.tabMetrics.length >= 2, 'Expected OS process metrics for both renderers');
    for (const metric of readyReport.tabMetrics) {
      assert.equal(metric.sandboxed, true, `Renderer pid ${metric.pid} must be OS-sandboxed`);
    }

    // Verify monochrome template tray icon registration
    assert.equal(readyReport.trays.length, 1, 'Expected one monochrome tray icon registered');
    assert.equal(readyReport.trays[0].isTemplateImage, true, 'Tray icon must be a macOS template image');
    assert.deepEqual(readyReport.trays[0].representations, [
      { width: 18, height: 18, scaleFactor: 1, isPng: true },
      { width: 36, height: 36, scaleFactor: 2, isPng: true },
    ]);

    // Verify real contextBridge API (window.nxrpc) inside both Full Window and Popover renderers
    const fw = readyReport.fullWindowCheck;
    assert.equal(fw.hasProcess, false, 'Full Window must not expose Node process');
    assert.equal(fw.hasRequire, false, 'Full Window must not expose Node require');
    assert.equal(fw.hasBridge, true, 'Full Window must expose window.nxrpc contextBridge API');
    assert.equal(fw.hasPreviewStubBridge, false, 'Full Window must not expose Preview Mode Stub bridge');
    assert.equal(fw.initialAuthStatus, 'unauthenticated');
    assert.equal(fw.initialPreviewMode, 'idle');
    assert.equal(fw.initialGameName, null);
    assert.equal(fw.initialGracePeriodSec, 180);
    assert.equal(fw.updatedPublishRpc, false);
    assert.equal(fw.updatedShowInDock, true);
    assert.equal(fw.updatedPreviewMode, 'paused');
    assert.equal(fw.gracePeriodAfterUpdate, 120);
    assert.equal(fw.restoredShowInDock, false);
    assert.equal(fw.dockCheckedAfterToggle, 'true');
    assert.equal(fw.launchChecked, 'false');
    assert.equal(fw.hasExpectedText, true, 'Full Window UI must render settings controls');
    assert.equal(fw.leaksPlaytime, false, 'Full Window must never expose playtime fields');

    const pv = readyReport.popoverCheck;
    assert.equal(pv.hasProcess, false, 'Popover must not expose Node process');
    assert.equal(pv.hasRequire, false, 'Popover must not expose Node require');
    assert.equal(pv.hasBridge, true, 'Popover must expose window.nxrpc contextBridge API');
    assert.equal(pv.gracePeriodSec, 180, 'Popover must receive updated shell state over real IPC');
    assert.equal(pv.hasDockSwitchInPopover, false, 'Popover must not display Show in Dock switch');
    assert.equal(pv.hasLaunchSwitchInPopover, false, 'Popover must not display Launch at Login switch');

    // 3. Verify app.requestSingleInstanceLock() by spawning a second instance against same userData dir
    const secondChild = spawn(binaryPath, [], {
      env: {
        ...process.env,
        NXRPC_SMOKE: '1',
        NXRPC_USER_DATA_DIR: smokeTempDir,
      },
      stdio: 'ignore',
    });
    const secondExit = await waitForExit(secondChild, 'second instance', 10_000);
    assert.equal(secondExit.code, 0, 'Second instance must exit cleanly with code 0 when lock fails');

    const secondInstanceReport = await waitForCondition(() => {
      const report = readJsonIfPresent(reportPath);
      return report && report.phase === 'second_instance_verified' ? report : null;
    }, 10_000, 'primary instance second-instance callback');

    assert.equal(secondInstanceReport.secondInstanceObserved, true);
    assert.equal(
      secondInstanceReport.fullWindowVisibleAfterSecondInstance,
      true,
      'Second-instance launch must focus and show the existing Full Window',
    );

    // 4. Clean shutdown of primary instance
    fs.writeFileSync(quitFlagPath, 'quit', 'utf8');
    const primaryExit = await waitForExit(primaryChild, 'primary smoke instance', 10_000);
    primaryChild = null;
    assert.equal(primaryExit.code, 0, 'Primary smoke instance must exit cleanly with code 0');

    console.log(
      JSON.stringify(
        {
          smokePassed: true,
          appPath,
          windowsChecked: readyReport.windows.length,
          sandboxedRenderers: readyReport.tabMetrics.length,
          trayIsTemplate: readyReport.trays[0].isTemplateImage,
          singleInstanceVerified: true,
        },
        null,
        2,
      ),
    );
  } finally {
    if (primaryChild && !primaryChild.killed) {
      primaryChild.kill('SIGKILL');
    }
    fs.rmSync(smokeTempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
