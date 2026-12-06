import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPackagedApp, validateSmokeReadyReport } from './smoke-lib.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT_DIR, 'out');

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

function verifyPackagedBundlePreLaunch({ platform, appPath, binaryPath }) {
  if (platform === 'darwin') {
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
    return;
  }

  if (platform === 'win32') {
    assert.ok(fs.statSync(binaryPath).size > 0, 'Packaged Windows nxrpc.exe must be non-empty');
    const iconResourcePath = path.join(appPath, 'resources', 'nxrpc.ico');
    assert.ok(
      fs.existsSync(iconResourcePath) && fs.statSync(iconResourcePath).size > 0,
      `Packaged Windows bundle must include ${iconResourcePath}`,
    );
  }
}

async function main() {
  const located = findPackagedApp(OUT_DIR, process.platform, process.arch);
  const { platform, appPath, binaryPath } = located;

  // 1. Verify OS-specific packaged bundle invariants
  verifyPackagedBundlePreLaunch(located);

  // 2. Launch packaged app in isolated smoke mode with temp userData directory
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

    validateSmokeReadyReport(readyReport, { platform, smokeTempDir });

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
          platform,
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
      if (process.platform === 'win32') {
        primaryChild.kill();
      } else {
        primaryChild.kill('SIGKILL');
      }
    }
    try {
      fs.rmSync(smokeTempDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    } catch {
      // Best-effort cleanup; ignore transient Chromium userData file locks on Windows.
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
