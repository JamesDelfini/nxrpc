import path from 'node:path';
import { app, session } from 'electron';
import { createAppRuntime } from './main/appRuntime';
import { createDiscordRpcTransport, createNoopDiscordTransport } from './main/discordTransport';
import { createElectronHostAdapter } from './main/electronHostAdapter';
import {
  createSmokeObserverCollector,
  startSmokeVerificationHarness,
} from './main/smokeVerification';

async function boot(): Promise<void> {
  const smokeUserDataDir = process.env.NXRPC_USER_DATA_DIR?.trim();
  if (smokeUserDataDir) {
    app.setPath('userData', smokeUserDataDir);
  }

  const isSmokeMode = process.env.NXRPC_SMOKE === '1';
  const smokeCollector = isSmokeMode ? createSmokeObserverCollector() : null;
  if (isSmokeMode) {
    app.commandLine.appendSwitch('use-mock-keychain');
  }

  const host = createElectronHostAdapter({
    devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL,
    rendererName: MAIN_WINDOW_VITE_NAME,
    smokeObserver: smokeCollector?.observer,
  });

  if (!host.requestSingleInstanceLock()) {
    host.quit();
    return;
  }

  await app.whenReady();

  if (!MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self';",
          ],
        },
      });
    });
  }

  const runtime = await createAppRuntime(host, {
    preloadPath: path.join(__dirname, 'preload.cjs'),
    discordTransport: isSmokeMode ? createNoopDiscordTransport() : createDiscordRpcTransport(),
  });

  const smokeReportPath = process.env.NXRPC_SMOKE_REPORT?.trim();
  if (isSmokeMode && smokeCollector && smokeReportPath && runtime) {
    await startSmokeVerificationHarness({
      app,
      runtime,
      collector: smokeCollector,
      reportPath: smokeReportPath,
    });
  }
}

boot().catch((error) => {
  console.error('[nxrpc] Fatal boot error:', error);
  app.exit(1);
});
