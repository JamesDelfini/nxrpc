import fs from 'node:fs';
import type { App, BrowserWindow } from 'electron';
import type { AppWindowKind } from '../shared/types';
import type { AppRuntime } from './appRuntime';
import { writeFileAtomicSync } from './atomicFile';
import type { HostWindowOptions, TemplateImageRepresentation } from './electronHost';
import type { SmokeHostObserver } from './electronHostAdapter';

interface SmokeWindowRecord {
  kind: AppWindowKind;
  webPreferences: HostWindowOptions['webPreferences'];
  win: BrowserWindow;
}

interface SmokeTrayRecord {
  isTemplateImage: boolean;
  representations: Array<{ width: number; height: number; scaleFactor: number; isPng: boolean }>;
}

export interface SmokeObserverCollector {
  observer: SmokeHostObserver;
  windows: SmokeWindowRecord[];
  trays: SmokeTrayRecord[];
}

export function createSmokeObserverCollector(): SmokeObserverCollector {
  const windows: SmokeWindowRecord[] = [];
  const trays: SmokeTrayRecord[] = [];
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  return {
    windows,
    trays,
    observer: {
      onWindowCreated: (details) => {
        windows.push(details);
      },
      onTrayCreated: (details: {
        isTemplateImage: boolean;
        representations: TemplateImageRepresentation[];
      }) => {
        trays.push({
          isTemplateImage: details.isTemplateImage,
          representations: details.representations.map((rep) => ({
            width: rep.width,
            height: rep.height,
            scaleFactor: rep.scaleFactor,
            isPng: rep.pngBuffer.subarray(0, 8).equals(pngHeader),
          })),
        });
      },
    },
  };
}

function writeReportAtomic(reportPath: string, payload: Record<string, unknown>): void {
  writeFileAtomicSync(reportPath, JSON.stringify(payload, null, 2));
}

/**
 * Runs inside the packaged app ONLY when NXRPC_SMOKE=1 to inspect live Electron windows,
 * OS sandbox metrics, tray template registration, real contextBridge roundtrips, and
 * single-instance second-launch focus behavior without touching user data or live accounts.
 */
export async function startSmokeVerificationHarness(options: {
  app: App;
  runtime: AppRuntime;
  collector: SmokeObserverCollector;
  reportPath: string;
}): Promise<void> {
  const { app, runtime, collector, reportPath } = options;
  const fullEntry = collector.windows.find((entry) => entry.kind === 'full');
  const popoverEntry = collector.windows.find((entry) => entry.kind === 'popover');
  if (!fullEntry || !popoverEntry) {
    throw new Error('Smoke verification expected both full and popover BrowserWindows.');
  }

  const fullWindowCheck = (await fullEntry.win.webContents.executeJavaScript(`
    (async () => {
      const deadline = Date.now() + 3000;
      while (!document.querySelector('.fw-shell') && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const hasProcess = typeof process !== 'undefined';
      const hasRequire = typeof require !== 'undefined';
      const hasBridge = typeof window.nxrpc === 'object' && typeof window.nxrpc.getShellState === 'function';
      const hasPreviewStubBridge = typeof window.nxrpc?.setPreviewStubMode !== 'undefined';
      const initial = await window.nxrpc.getShellState();
      const updated = await window.nxrpc.updateSettings({
        publishRpc: false,
        showInDock: true,
        launchAtLogin: false,
        autoUpdate: false,
      });
      const graceUpdated = await window.nxrpc.setGracePeriodSec(120);
      await new Promise((resolve) => setTimeout(resolve, 40));
      const shellEl = document.querySelector('.fw-shell');
      const renderedPlatform = shellEl?.getAttribute('data-platform') ?? null;
      const hasShowInDockSwitch = Boolean(document.querySelector('[aria-label="Show in Dock"]'));
      const hasLaunchAtLoginSwitch = Boolean(document.querySelector('[aria-label="Launch at Login"]'));
      const hasAutoUpdateSwitch = Boolean(document.querySelector('[aria-label="Auto-Update"]'));
      const restored = await window.nxrpc.updateSettings({
        publishRpc: true,
        showInDock: false,
        autoUpdate: true,
      });
      await window.nxrpc.setGracePeriodSec(180);
      const bodyText = document.body.innerText;
      const hasExpectedText = bodyText.includes('nxrpc') && bodyText.includes('Guided Setup');
      const leaksPlaytime =
        bodyText.includes('totalPlayTime') || bodyText.includes('firstPlayedAt');
      return {
        hasProcess,
        hasRequire,
        hasBridge,
        hasPreviewStubBridge,
        initialPlatform: initial.platform,
        renderedPlatform,
        initialAuthStatus: initial.auth.status,
        initialPreviewMode: initial.preview.mode,
        initialGameName: initial.preview.gameName,
        initialGracePeriodSec: initial.gracePeriodSec,
        initialAutoUpdate: initial.settings.autoUpdate,
        initialUpdateStatus: initial.update.status,
        updatedPublishRpc: updated.settings.publishRpc,
        updatedShowInDock: updated.settings.showInDock,
        updatedAutoUpdate: updated.settings.autoUpdate,
        updatedPreviewMode: updated.preview.mode,
        gracePeriodAfterUpdate: graceUpdated.gracePeriodSec,
        restoredShowInDock: restored.settings.showInDock,
        restoredAutoUpdate: restored.settings.autoUpdate,
        hasShowInDockSwitch,
        hasLaunchAtLoginSwitch,
        hasAutoUpdateSwitch,
        hasExpectedText,
        leaksPlaytime,
      };
    })();
  `)) as Record<string, unknown>;

  const popoverCheck = (await popoverEntry.win.webContents.executeJavaScript(`
    (async () => {
      const deadline = Date.now() + 3000;
      while (!document.querySelector('.popover-vB') && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const shell = await window.nxrpc.getShellState();
      return {
        hasProcess: typeof process !== 'undefined',
        hasRequire: typeof require !== 'undefined',
        hasBridge: typeof window.nxrpc === 'object' && typeof window.nxrpc.getShellState === 'function',
        gracePeriodSec: shell.gracePeriodSec,
        hasDockSwitchInPopover: Boolean(document.querySelector('[aria-label="Show in Dock"]')),
        hasLaunchSwitchInPopover: Boolean(document.querySelector('[aria-label="Launch at Login"]')),
        hasAutoUpdateSwitchInPopover: Boolean(document.querySelector('[aria-label="Auto-Update"]')),
      };
    })();
  `)) as Record<string, unknown>;

  const tabMetrics = app
    .getAppMetrics()
    .filter((metric) => metric.type === 'Tab')
    .map((metric) => ({
      pid: metric.pid,
      sandboxed: Boolean(metric.sandboxed),
    }));

  const report: Record<string, unknown> = {
    phase: 'ready',
    platform: process.platform,
    pid: process.pid,
    isPackaged: app.isPackaged,
    appName: app.getName(),
    userDataPath: app.getPath('userData'),
    windows: collector.windows.map((entry) => ({
      kind: entry.kind,
      sandbox: entry.webPreferences.sandbox,
      contextIsolation: entry.webPreferences.contextIsolation,
      nodeIntegration: entry.webPreferences.nodeIntegration,
      initialVisible: entry.win.isVisible(),
    })),
    tabMetrics,
    trays: collector.trays,
    fullWindowCheck,
    popoverCheck,
    secondInstanceObserved: false,
    fullWindowVisibleAfterSecondInstance: false,
  };

  if (!fullEntry.win.isDestroyed() && fullEntry.win.isVisible()) {
    fullEntry.win.hide();
  }

  writeReportAtomic(reportPath, report);

  app.on('second-instance', () => {
    setTimeout(() => {
      report.phase = 'second_instance_verified';
      report.secondInstanceObserved = true;
      report.fullWindowVisibleAfterSecondInstance = !fullEntry.win.isDestroyed() && fullEntry.win.isVisible();
      writeReportAtomic(reportPath, report);
    }, 50);
  });

  const quitFlagPath = `${reportPath}.quit`;
  const quitWatcher = setInterval(() => {
    if (fs.existsSync(quitFlagPath)) {
      clearInterval(quitWatcher);
      runtime.quit();
    }
  }, 50);
  quitWatcher.unref();

  const safetyTimeout = setTimeout(() => {
    clearInterval(quitWatcher);
    runtime.quit();
  }, 30_000);
  safetyTimeout.unref();
}
