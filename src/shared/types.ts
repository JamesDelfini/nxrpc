export type PreviewMode = 'live' | 'grace' | 'discord_offline' | 'paused' | 'idle';

export type ConsolePlatform = 'Switch' | 'Switch 2';

export interface ActivityToggleSettings {
  publishRpc: boolean;
  showSysDescription: boolean;
  showConsoleBadge: boolean;
  showInDock: boolean;
}

export interface PresencePreviewState {
  mode: PreviewMode;
  targetName: string;
  platform: ConsolePlatform | null;
  gameName: string | null;
  sysDescription: string | null;
  imageUri: string | null;
  startedAtEpochMs: number | null;
  graceRemainingSec: number | null;
  syncedSecondsAgo: number;
  outgoingDiscordPayload: Record<string, unknown> | null;
}

export type AppWindowKind = 'popover' | 'full';

export type AuthSessionStatus =
  | 'unauthenticated'
  | 'signing_in'
  | 'authenticated'
  | 'reauth_required'
  | 'transient_error'
  | 'vault_unavailable';

export type FProviderKind = 'imink' | 'nxapi-znca-api' | 'custom';

export interface WatcherAccountSummary {
  country: string;
  language: string;
  displayName: string | null;
}

export interface AuthSessionState {
  status: AuthSessionStatus;
  hasSessionToken: boolean;
  pendingSystemBrowserUrl: boolean;
  activeFProvider: FProviderKind | null;
  watcherAccount: WatcherAccountSummary | null;
  errorMessage: string | null;
  reauthPrompt: string | null;
}

export interface AppShellState {
  preview: PresencePreviewState;
  settings: ActivityToggleSettings;
  auth: AuthSessionState;
  fProviderCustomUrl: string | null;
  popoverVisible: boolean;
  fullWindowVisible: boolean;
}
