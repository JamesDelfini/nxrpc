import path from 'node:path';
import { app, session } from 'electron';
import { createAppRuntime } from './main/appRuntime';
import { createDiscordRpcTransport } from './main/discordTransport';
import { createElectronHostAdapter } from './main/electronHostAdapter';

async function boot(): Promise<void> {
  const host = createElectronHostAdapter({
    devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL,
    rendererName: MAIN_WINDOW_VITE_NAME,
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

  await createAppRuntime(host, {
    preloadPath: path.join(__dirname, 'preload.cjs'),
    discordTransport: createDiscordRpcTransport(),
  });
}

void boot();
