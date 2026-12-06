import type { AppPlatform, AppWindowKind } from '../shared/types';

export interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HostTitleBarOverlay {
  color: string;
  symbolColor: string;
  height: number;
}

export interface HostWindowOptions {
  kind: AppWindowKind;
  width: number;
  height: number;
  minWidth?: number;
  minHeight?: number;
  show: boolean;
  frame: boolean;
  resizable: boolean;
  transparent?: boolean;
  alwaysOnTop?: boolean;
  skipTaskbar?: boolean;
  autoHideMenuBar?: boolean;
  title: string;
  icon?: string;
  titleBarStyle?: 'default' | 'hidden' | 'hiddenInset';
  titleBarOverlay?: boolean | HostTitleBarOverlay;
  webPreferences: {
    preload: string;
    sandbox: true;
    contextIsolation: true;
    nodeIntegration: false;
  };
}

export interface HostWindow {
  loadView: (view: AppWindowKind) => Promise<void>;
  show: () => void;
  hide: () => void;
  focus: () => void;
  close: () => void;
  destroy: () => void;
  isVisible: () => boolean;
  isDestroyed: () => boolean;
  setBounds: (bounds: Partial<Rectangle>) => void;
  getBounds: () => Rectangle;
  send: (channel: string, payload: unknown) => void;
  onClose: (listener: (event: { preventDefault: () => void }) => void) => void;
  onClosed: (listener: () => void) => void;
  onBlur: (listener: () => void) => void;
}

export interface HostImage {
  setTemplateImage: (isTemplate: boolean) => void;
  isTemplateImage: () => boolean;
}

export type TrayMenuItem =
  | { label: string; accelerator?: string; click: () => void }
  | { type: 'separator' };

export interface HostTray {
  onClick: (listener: () => void) => void;
  onDoubleClick: (listener: () => void) => void;
  onRightClick: (listener: () => void) => void;
  getBounds: () => Rectangle;
  popUpContextMenu: (items: TrayMenuItem[]) => void;
  setImage: (image: HostImage) => void;
  setToolTip: (tooltip: string) => void;
  destroy: () => void;
}

export interface TemplateImageRepresentation {
  width: number;
  height: number;
  pngBuffer: Buffer;
  scaleFactor: number;
}

export interface OAuthWindowOptions {
  width: number;
  height: number;
  title: string;
  webPreferences: {
    partition: 'persist:nintendo-auth';
    sandbox: true;
    contextIsolation: true;
    nodeIntegration: false;
  };
}

export interface OAuthNavigationEvent {
  url: string;
  preventDefault: () => void;
}

export interface HostOAuthWindow {
  loadURL: (url: string) => Promise<void>;
  focus: () => void;
  close: () => void;
  destroy: () => void;
  isDestroyed: () => boolean;
  onWillRedirect: (listener: (event: OAuthNavigationEvent) => void) => void;
  onWillNavigate: (listener: (event: OAuthNavigationEvent) => void) => void;
  onClosed: (listener: () => void) => void;
}

export interface HostSafeStorage {
  isAsyncEncryptionAvailable: () => Promise<boolean>;
  encryptStringAsync: (plainText: string) => Promise<Buffer>;
  decryptStringAsync: (encrypted: Buffer) => Promise<{ result: string; shouldReEncrypt: boolean }>;
}

export interface LaunchAtLoginOptions {
  args?: string[];
}

export interface ElectronHost {
  platform: AppPlatform;
  getStartupArgs: () => string[];
  isDarkTheme: () => boolean;
  onThemeUpdated: (listener: () => void) => () => void;
  requestSingleInstanceLock: () => boolean;
  onSecondInstance: (listener: (argv?: string[]) => void) => void;
  onOpenUrl?: (listener: (url: string) => void) => void;
  registerProtocolClient?: (scheme: string) => boolean;
  onBeforeQuit: (listener: () => void) => void;
  onWindowAllClosed: (listener: () => void) => void;
  quit: () => void;
  setDockVisible: (visible: boolean) => void;
  setLaunchAtLogin: (enabled: boolean, options?: LaunchAtLoginOptions) => void;
  createWindow: (options: HostWindowOptions) => HostWindow;
  createOAuthWindow: (options: OAuthWindowOptions) => HostOAuthWindow;
  createTemplateImage: (representations: TemplateImageRepresentation[]) => HostImage;
  createTray: (image: HostImage, tooltip: string) => HostTray;
  getWorkAreaForPoint: (point: { x: number; y: number }) => Rectangle;
  handleIpc: (channel: string, handler: (...args: unknown[]) => unknown) => void;
  removeIpcHandler: (channel: string) => void;
  getUserDataPath: () => string;
  openExternal: (url: string) => Promise<void>;
  clearPartitionStorage: (partition: string) => Promise<void>;
  safeStorage: HostSafeStorage;
  now: () => number;
}
