import path from 'node:path';
import {
  BrowserWindow,
  Menu,
  Tray,
  app,
  ipcMain,
  nativeImage,
  nativeTheme,
  safeStorage,
  screen,
  session,
  shell,
  type NativeImage,
} from 'electron';
import type { AppWindowKind } from '../shared/types';
import type {
  ElectronHost,
  HostImage,
  HostOAuthWindow,
  HostTray,
  HostWindow,
  HostWindowOptions,
  OAuthNavigationEvent,
  OAuthWindowOptions,
  Rectangle,
  TemplateImageRepresentation,
  TrayMenuItem,
} from './electronHost';
import { resolveWindowsWindowIconPath } from './windowIcon';
import { resolveWindowsTaskbarDarkTheme } from './windowsTheme';

export interface SmokeHostObserver {
  onWindowCreated: (details: {
    kind: AppWindowKind;
    webPreferences: HostWindowOptions['webPreferences'];
    win: BrowserWindow;
  }) => void;
  onTrayCreated: (details: {
    isTemplateImage: boolean;
    representations: TemplateImageRepresentation[];
  }) => void;
}

export interface ElectronHostAdapterConfig {
  devServerUrl: string | undefined;
  rendererName: string;
  smokeObserver?: SmokeHostObserver;
}

export function createElectronHostAdapter(config: ElectronHostAdapterConfig): ElectronHost {
  const nativeImages = new WeakMap<HostImage, NativeImage>();
  const imageRepresentations = new WeakMap<HostImage, TemplateImageRepresentation[]>();
  let lockResult: boolean | null = null;
  let openUrlListener: ((url: string) => void) | null = null;
  const pendingOpenUrls: string[] = [];

  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (openUrlListener) {
      openUrlListener(url);
    } else {
      pendingOpenUrls.push(url);
    }
  });

  const loadViewIntoWindow = async (win: BrowserWindow, view: AppWindowKind): Promise<void> => {
    if (config.devServerUrl) {
      const url = new URL(config.devServerUrl);
      url.searchParams.set('view', view);
      await win.loadURL(url.toString());
      return;
    }

    const htmlPath = path.join(__dirname, '../renderer', config.rendererName, 'index.html');
    await win.loadFile(htmlPath, { query: { view } });
  };

  const resolveWindowIcon = (explicitIcon?: string): string | undefined =>
    explicitIcon ??
    resolveWindowsWindowIconPath({
      platform: process.platform,
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
    });

  const requireNativeImage = (image: HostImage): NativeImage => {
    const native = nativeImages.get(image);
    if (!native) {
      throw new Error('Expected HostImage created by createTemplateImage');
    }
    return native;
  };

  return {
    platform: process.platform,
    getStartupArgs: () => [...process.argv],
    isDarkTheme: () =>
      resolveWindowsTaskbarDarkTheme({
        platform: process.platform,
        fallbackDarkTheme: nativeTheme.shouldUseDarkColors,
      }),
    onThemeUpdated: (listener) => {
      nativeTheme.on('updated', listener);
      return () => {
        nativeTheme.off('updated', listener);
      };
    },
    requestSingleInstanceLock: () => {
      if (lockResult === null) {
        lockResult = app.requestSingleInstanceLock();
      }
      return lockResult;
    },
    onSecondInstance: (listener) => {
      app.on('second-instance', (_event, commandLine) => listener(commandLine));
    },
    onOpenUrl: (listener) => {
      openUrlListener = listener;
      while (pendingOpenUrls.length > 0) {
        const nextUrl = pendingOpenUrls.shift();
        if (nextUrl) {
          listener(nextUrl);
        }
      }
    },
    registerProtocolClient: (scheme) => {
      if (process.env.NXRPC_SMOKE === '1') {
        return false;
      }
      try {
        if (process.defaultApp && process.argv.length >= 2) {
          return app.setAsDefaultProtocolClient(scheme, process.execPath, [
            path.resolve(process.argv[1]!),
          ]);
        }
        return app.setAsDefaultProtocolClient(scheme);
      } catch {
        return false;
      }
    },
    onBeforeQuit: (listener) => {
      app.on('before-quit', () => listener());
    },
    onWindowAllClosed: (listener) => {
      app.on('window-all-closed', () => listener());
    },
    quit: () => {
      app.quit();
    },
    setDockVisible: (visible) => {
      if (process.platform !== 'darwin') return;
      if (visible) {
        void app.dock?.show();
      } else {
        app.dock?.hide();
      }
    },
    setLaunchAtLogin: (enabled, loginOptions) => {
      if (process.platform !== 'darwin' && process.platform !== 'win32') return;
      if (process.env.NXRPC_SMOKE === '1') return;
      try {
        if (process.platform === 'win32') {
          const args = loginOptions?.args;
          const current = app.getLoginItemSettings(args ? { args } : undefined);
          if (current.openAtLogin !== enabled) {
            app.setLoginItemSettings({ openAtLogin: enabled, ...(args ? { args } : {}) });
          }
          return;
        }
        if (app.getLoginItemSettings().openAtLogin !== enabled) {
          app.setLoginItemSettings({ openAtLogin: enabled });
        }
      } catch {
        // Ignore login item registration errors when unpackaged/unsigned in local dev.
      }
    },
    createWindow: (options: HostWindowOptions): HostWindow => {
      if (process.platform === 'win32' && options.autoHideMenuBar) {
        Menu.setApplicationMenu(null);
      }
      const windowIcon = resolveWindowIcon(options.icon);
      const win = new BrowserWindow({
        width: options.width,
        height: options.height,
        minWidth: options.minWidth,
        minHeight: options.minHeight,
        show: options.show,
        frame: options.frame,
        resizable: options.resizable,
        transparent: options.transparent,
        alwaysOnTop: options.alwaysOnTop,
        skipTaskbar: options.skipTaskbar,
        autoHideMenuBar: options.autoHideMenuBar,
        title: options.title,
        ...(windowIcon ? { icon: windowIcon } : {}),
        titleBarStyle: options.titleBarStyle,
        titleBarOverlay: options.titleBarOverlay,
        backgroundColor: options.kind === 'popover' ? '#00000000' : '#16181f',
        vibrancy: process.platform === 'darwin' && options.kind === 'popover' ? 'popover' : undefined,
        webPreferences: {
          preload: options.webPreferences.preload,
          sandbox: options.webPreferences.sandbox,
          contextIsolation: options.webPreferences.contextIsolation,
          nodeIntegration: options.webPreferences.nodeIntegration,
        },
      });
      if (options.autoHideMenuBar) {
        win.setMenuBarVisibility(false);
        if (process.platform === 'win32') {
          win.removeMenu();
        }
      }

      win.webContents.setWindowOpenHandler(({ url }) => {
        try {
          const parsed = new URL(url);
          if (parsed.protocol === 'https:') {
            void shell.openExternal(parsed.toString());
          }
        } catch {
          // Ignore malformed external URLs.
        }
        return { action: 'deny' };
      });
      win.webContents.on('will-navigate', (event, targetUrl) => {
        const allowedDevOrigin = config.devServerUrl ? new URL(config.devServerUrl).origin : null;
        if (allowedDevOrigin && targetUrl.startsWith(allowedDevOrigin)) return;
        if (!config.devServerUrl && targetUrl.startsWith('file://')) return;
        event.preventDefault();
      });
      config.smokeObserver?.onWindowCreated({
        kind: options.kind,
        webPreferences: options.webPreferences,
        win,
      });

      return {
        loadView: (view) => loadViewIntoWindow(win, view),
        show: () => {
          if (win.isMinimized()) {
            win.restore();
          }
          win.show();
        },
        hide: () => win.hide(),
        focus: () => win.focus(),
        close: () => win.close(),
        destroy: () => win.destroy(),
        isVisible: () => win.isVisible(),
        isDestroyed: () => win.isDestroyed(),
        setBounds: (bounds: Partial<Rectangle>) => win.setBounds(bounds),
        getBounds: () => win.getBounds(),
        send: (channel, payload) => win.webContents.send(channel, payload),
        onClose: (listener) => {
          win.on('close', (event) => listener(event));
        },
        onClosed: (listener) => {
          win.on('closed', () => listener());
        },
        onBlur: (listener) => {
          win.on('blur', () => listener());
        },
      };
    },
    createOAuthWindow: (options: OAuthWindowOptions): HostOAuthWindow => {
      const windowIcon = resolveWindowIcon();
      const win = new BrowserWindow({
        width: options.width,
        height: options.height,
        title: options.title,
        ...(windowIcon ? { icon: windowIcon } : {}),
        show: true,
        resizable: true,
        backgroundColor: '#16181f',
        webPreferences: {
          partition: options.webPreferences.partition,
          sandbox: options.webPreferences.sandbox,
          contextIsolation: options.webPreferences.contextIsolation,
          nodeIntegration: options.webPreferences.nodeIntegration,
        },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

      const wrapNavigation =
        (listener: (event: OAuthNavigationEvent) => void) =>
        (event: { preventDefault: () => void; url?: string }, legacyUrl: string) => {
          listener({
            url: event.url || legacyUrl,
            preventDefault: () => event.preventDefault(),
          });
        };

      return {
        loadURL: (url) => win.loadURL(url),
        focus: () => win.focus(),
        close: () => win.close(),
        destroy: () => win.destroy(),
        isDestroyed: () => win.isDestroyed(),
        onWillRedirect: (listener) => {
          win.webContents.on('will-redirect', wrapNavigation(listener));
        },
        onWillNavigate: (listener) => {
          win.webContents.on('will-navigate', wrapNavigation(listener));
        },
        onClosed: (listener) => {
          win.on('closed', () => listener());
        },
      };
    },
    createTemplateImage: (representations: TemplateImageRepresentation[]): HostImage => {
      const img = nativeImage.createEmpty();
      for (const rep of representations) {
        img.addRepresentation({
          width: rep.width,
          height: rep.height,
          buffer: rep.pngBuffer,
          scaleFactor: rep.scaleFactor,
        });
      }
      const wrapped: HostImage = {
        setTemplateImage: (isTemplate) => img.setTemplateImage(isTemplate),
        isTemplateImage: () => img.isTemplateImage(),
      };
      nativeImages.set(wrapped, img);
      imageRepresentations.set(wrapped, representations);
      return wrapped;
    },
    createTray: (image: HostImage, tooltip: string): HostTray => {
      const tray = new Tray(requireNativeImage(image));
      tray.setToolTip(tooltip);
      config.smokeObserver?.onTrayCreated({
        isTemplateImage: image.isTemplateImage(),
        representations: imageRepresentations.get(image) ?? [],
      });
      return {
        onClick: (listener) => {
          tray.on('click', () => listener());
        },
        onDoubleClick: (listener) => {
          tray.on('double-click', () => listener());
        },
        onRightClick: (listener) => {
          tray.on('right-click', () => listener());
        },
        getBounds: () => tray.getBounds(),
        popUpContextMenu: (items: TrayMenuItem[]) => {
          const menu = Menu.buildFromTemplate(
            items.map((item) =>
              'type' in item
                ? { type: 'separator' as const }
                : { label: item.label, accelerator: item.accelerator, click: item.click },
            ),
          );
          tray.popUpContextMenu(menu);
        },
        setImage: (nextImage: HostImage) => {
          tray.setImage(requireNativeImage(nextImage));
        },
        setToolTip: (nextTooltip) => tray.setToolTip(nextTooltip),
        destroy: () => tray.destroy(),
      };
    },
    getWorkAreaForPoint: (point) => screen.getDisplayNearestPoint(point).workArea,
    handleIpc: (channel, handler) => {
      ipcMain.handle(channel, (event, ...args) => handler(event, ...args));
    },
    removeIpcHandler: (channel) => {
      ipcMain.removeHandler(channel);
    },
    getUserDataPath: () => app.getPath('userData'),
    openExternal: async (url: string) => {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') {
        throw new Error('Refusing to open non-HTTPS external URL');
      }
      await shell.openExternal(parsed.toString());
    },
    clearPartitionStorage: async (partition: string) => {
      const partSession = session.fromPartition(partition);
      await partSession.clearStorageData();
      await partSession.clearAuthCache();
    },
    safeStorage: {
      isAsyncEncryptionAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
      encryptStringAsync: (plainText: string) => safeStorage.encryptStringAsync(plainText),
      decryptStringAsync: (encrypted: Buffer) => safeStorage.decryptStringAsync(encrypted),
    },
    now: () => Date.now(),
  };
}
