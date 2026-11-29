import path from 'node:path';
import {
  BrowserWindow,
  Menu,
  Tray,
  app,
  ipcMain,
  nativeImage,
  screen,
  type NativeImage,
} from 'electron';
import type { AppWindowKind } from '../shared/types';
import type {
  ElectronHost,
  HostImage,
  HostTray,
  HostWindow,
  HostWindowOptions,
  Rectangle,
  TemplateImageRepresentation,
  TrayMenuItem,
} from './electronHost';

export interface ElectronHostAdapterConfig {
  devServerUrl: string | undefined;
  rendererName: string;
}

export function createElectronHostAdapter(config: ElectronHostAdapterConfig): ElectronHost {
  const nativeImages = new WeakMap<HostImage, NativeImage>();
  let lockResult: boolean | null = null;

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

  return {
    requestSingleInstanceLock: () => {
      if (lockResult === null) {
        lockResult = app.requestSingleInstanceLock();
      }
      return lockResult;
    },
    onSecondInstance: (listener) => {
      app.on('second-instance', () => listener());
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
    createWindow: (options: HostWindowOptions): HostWindow => {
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
        title: options.title,
        titleBarStyle: options.titleBarStyle,
        backgroundColor: options.kind === 'popover' ? '#00000000' : '#16181f',
        vibrancy: options.kind === 'popover' ? 'popover' : undefined,
        webPreferences: {
          preload: options.webPreferences.preload,
          sandbox: options.webPreferences.sandbox,
          contextIsolation: options.webPreferences.contextIsolation,
          nodeIntegration: options.webPreferences.nodeIntegration,
        },
      });

      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event, targetUrl) => {
        const allowedDevOrigin = config.devServerUrl ? new URL(config.devServerUrl).origin : null;
        if (allowedDevOrigin && targetUrl.startsWith(allowedDevOrigin)) return;
        if (!config.devServerUrl && targetUrl.startsWith('file://')) return;
        event.preventDefault();
      });

      return {
        loadView: (view) => loadViewIntoWindow(win, view),
        show: () => win.show(),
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
      return wrapped;
    },
    createTray: (image: HostImage, tooltip: string): HostTray => {
      const native = nativeImages.get(image);
      if (!native) {
        throw new Error('Expected HostImage created by createTemplateImage');
      }
      const tray = new Tray(native);
      tray.setToolTip(tooltip);
      return {
        onClick: (listener) => {
          tray.on('click', () => listener());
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
    now: () => Date.now(),
  };
}
