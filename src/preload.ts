import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC_CHANNELS, type NxrpcApi } from './shared/ipc';
import type { ActivityToggleSettings, AppShellState } from './shared/types';

const nxrpcApi: NxrpcApi = {
  getShellState: () => ipcRenderer.invoke(IPC_CHANNELS.GET_SHELL_STATE) as Promise<AppShellState>,
  updateSettings: (patch: Partial<ActivityToggleSettings>) =>
    ipcRenderer.invoke(IPC_CHANNELS.UPDATE_SETTINGS, patch) as Promise<AppShellState>,
  pollNow: () => ipcRenderer.invoke(IPC_CHANNELS.POLL_NOW) as Promise<AppShellState>,
  startOAuthWindow: () =>
    ipcRenderer.invoke(IPC_CHANNELS.START_OAUTH_WINDOW) as Promise<AppShellState>,
  openOAuthSystemBrowser: () =>
    ipcRenderer.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER) as Promise<AppShellState>,
  submitOAuthRedirectUrl: (redirectUrl: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL, redirectUrl) as Promise<AppShellState>,
  retryAuthSession: () =>
    ipcRenderer.invoke(IPC_CHANNELS.RETRY_AUTH_SESSION) as Promise<AppShellState>,
  signOut: () => ipcRenderer.invoke(IPC_CHANNELS.SIGN_OUT) as Promise<AppShellState>,
  setFProviderUrl: (url: string | null) =>
    ipcRenderer.invoke(IPC_CHANNELS.SET_F_PROVIDER_URL, url) as Promise<AppShellState>,
  setNxapiAuthClientId: (clientId: string | null) =>
    ipcRenderer.invoke(IPC_CHANNELS.SET_NXAPI_AUTH_CLIENT_ID, clientId) as Promise<AppShellState>,
  setZncaConsentAccepted: (accepted: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.SET_ZNCA_CONSENT, accepted) as Promise<AppShellState>,
  setDiscordSwitchClientId: (clientId: string | null) =>
    ipcRenderer.invoke(IPC_CHANNELS.SET_DISCORD_SWITCH_CLIENT_ID, clientId) as Promise<AppShellState>,
  setDiscordSwitch2ClientId: (clientId: string | null) =>
    ipcRenderer.invoke(IPC_CHANNELS.SET_DISCORD_SWITCH2_CLIENT_ID, clientId) as Promise<AppShellState>,
  setGracePeriodSec: (seconds: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.SET_GRACE_PERIOD, seconds) as Promise<AppShellState>,
  refreshFriendList: () =>
    ipcRenderer.invoke(IPC_CHANNELS.REFRESH_FRIEND_LIST) as Promise<AppShellState>,
  selectTargetProfile: (nsaId: string | null) =>
    ipcRenderer.invoke(IPC_CHANNELS.SELECT_TARGET_PROFILE, nsaId) as Promise<AppShellState>,
  openFullWindow: () => ipcRenderer.invoke(IPC_CHANNELS.OPEN_FULL_WINDOW) as Promise<void>,
  hidePopover: () => ipcRenderer.invoke(IPC_CHANNELS.HIDE_POPOVER) as Promise<void>,
  quit: () => ipcRenderer.invoke(IPC_CHANNELS.QUIT_APP) as Promise<void>,
  subscribe: (listener: (state: AppShellState) => void) => {
    const handler = (_event: IpcRendererEvent, nextState: AppShellState) => {
      listener(nextState);
    };
    ipcRenderer.on(IPC_CHANNELS.SHELL_STATE_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.SHELL_STATE_CHANGED, handler);
    };
  },
};

contextBridge.exposeInMainWorld('nxrpc', nxrpcApi);
