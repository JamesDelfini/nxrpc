import type { ActivityToggleSettings, AppShellState } from './types';

export const IPC_CHANNELS = {
  GET_SHELL_STATE: 'nxrpc:get-shell-state',
  UPDATE_SETTINGS: 'nxrpc:update-settings',
  POLL_NOW: 'nxrpc:poll-now',
  OPEN_OAUTH_SYSTEM_BROWSER: 'nxrpc:open-oauth-system-browser',
  SUBMIT_OAUTH_REDIRECT_URL: 'nxrpc:submit-oauth-redirect-url',
  RETRY_AUTH_SESSION: 'nxrpc:retry-auth-session',
  SIGN_OUT: 'nxrpc:sign-out',
  SET_F_PROVIDER_URL: 'nxrpc:set-f-provider-url',
  SET_NXAPI_AUTH_CLIENT_ID: 'nxrpc:set-nxapi-auth-client-id',
  SET_ZNCA_CONSENT: 'nxrpc:set-znca-consent',
  COMPLETE_ONBOARDING: 'nxrpc:complete-onboarding',
  SET_DISCORD_CLIENT_ID: 'nxrpc:set-discord-client-id',
  SET_GRACE_PERIOD: 'nxrpc:set-grace-period',
  REFRESH_FRIEND_LIST: 'nxrpc:refresh-friend-list',
  SELECT_TARGET_PROFILE: 'nxrpc:select-target-profile',
  OPEN_FULL_WINDOW: 'nxrpc:open-full-window',
  HIDE_POPOVER: 'nxrpc:hide-popover',
  CHECK_FOR_UPDATES: 'nxrpc:check-for-updates',
  DOWNLOAD_UPDATE: 'nxrpc:download-update',
  INSTALL_UPDATE: 'nxrpc:install-update',
  DISMISS_UPDATE: 'nxrpc:dismiss-update',
  QUIT_APP: 'nxrpc:quit-app',
  SHELL_STATE_CHANGED: 'nxrpc:shell-state-changed',
} as const;

export interface NxrpcApi {
  getShellState: () => Promise<AppShellState>;
  updateSettings: (patch: Partial<ActivityToggleSettings>) => Promise<AppShellState>;
  pollNow: () => Promise<AppShellState>;
  openOAuthSystemBrowser: () => Promise<AppShellState>;
  submitOAuthRedirectUrl: (redirectUrl: string) => Promise<AppShellState>;
  retryAuthSession: () => Promise<AppShellState>;
  signOut: () => Promise<AppShellState>;
  setFProviderUrl: (url: string | null) => Promise<AppShellState>;
  setNxapiAuthClientId: (clientId: string | null) => Promise<AppShellState>;
  setZncaConsentAccepted: (accepted: boolean) => Promise<AppShellState>;
  completeOnboarding: () => Promise<AppShellState>;
  setDiscordClientId: (clientId: string | null) => Promise<AppShellState>;
  setGracePeriodSec: (seconds: number) => Promise<AppShellState>;
  refreshFriendList: () => Promise<AppShellState>;
  selectTargetProfile: (nsaId: string | null) => Promise<AppShellState>;
  openFullWindow: () => Promise<void>;
  hidePopover: () => Promise<void>;
  checkForUpdates: () => Promise<AppShellState>;
  downloadUpdate: () => Promise<AppShellState>;
  installUpdate: () => Promise<AppShellState>;
  dismissUpdate: () => Promise<AppShellState>;
  quit: () => Promise<void>;
  subscribe: (listener: (state: AppShellState) => void) => () => void;
}
