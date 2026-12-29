export type PreviewMode = 'live' | 'grace' | 'discord_offline' | 'paused' | 'idle';

export type ConsolePlatform = 'Switch' | 'Switch 2';

export type OnlinePresenceState = 'PLAYING' | 'ONLINE' | 'INACTIVE' | 'OFFLINE';

export interface SanitizedFriendGame {
  name: string;
  imageUri: string | null;
  shopUri: string | null;
  sysDescription: string | null;
}

export interface SanitizedFriendPresence {
  state: OnlinePresenceState;
  updatedAt: number | null;
  logoutAt: number | null;
  platform: ConsolePlatform | null;
  game: SanitizedFriendGame | null;
}

export interface SanitizedFriendEntry {
  nsaId: string;
  name: string;
  imageUri: string | null;
  presence: SanitizedFriendPresence;
}

export interface PresenceSnapshot {
  targetNsaId: string;
  targetName: string;
  targetImageUri: string | null;
  state: OnlinePresenceState;
  platform: ConsolePlatform | null;
  game: SanitizedFriendGame | null;
  updatedAt: number | null;
  logoutAt: number | null;
  syncedAtMs: number;
}

export interface TargetProfileState {
  selectedNsaId: string | null;
  profile: SanitizedFriendEntry | null;
  snapshot: PresenceSnapshot | null;
  notFoundOnFriendList: boolean;
}

export type FriendListStatus = 'idle' | 'loading' | 'loaded' | 'error';

export interface FriendPickerState {
  status: FriendListStatus;
  items: SanitizedFriendEntry[];
  lastFetchedAtMs: number | null;
  errorMessage: string | null;
}

export interface ActivityToggleSettings {
  publishRpc: boolean;
  showSysDescription: boolean;
  showGithubButton: boolean;
  showInDock: boolean;
  launchAtLogin: boolean;
  autoUpdate: boolean;
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'applying'
  | 'error';

export type UpdateAssetKind = 'zip' | 'dmg' | 'inno-setup';

export interface AppUpdateState {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  releaseUrl: string | null;
  assetName: string | null;
  assetKind: UpdateAssetKind | null;
  downloadProgress: number | null;
  lastCheckedAtMs: number | null;
  errorMessage: string | null;
  dismissedVersion: string | null;
  manualActionOnly: boolean;
}

export interface PresencePreviewBaseFields {
  targetName: string;
  platform: ConsolePlatform | null;
  gameName: string | null;
  sysDescription: string | null;
  imageUri: string | null;
  startedAtEpochMs: number | null;
  graceRemainingSec: number | null;
  graceExpiresAtEpochMs?: number | null;
  syncedSecondsAgo: number;
  syncedAtEpochMs?: number | null;
}

export interface PresencePreviewState extends PresencePreviewBaseFields {
  mode: PreviewMode;
  outgoingDiscordPayload: Record<string, unknown> | null;
}

export type AppPlatform = 'darwin' | 'win32' | (string & {});

export type AppWindowKind = 'popover' | 'full';

export type AuthSessionStatus =
  | 'unauthenticated'
  | 'signing_in'
  | 'authenticated'
  | 'reauth_required'
  | 'transient_error'
  | 'vault_unavailable';

export type FProviderKind = 'nxapi-znca-api' | 'custom';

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

export type PollingStatus = 'idle' | 'active' | 'backoff' | 'paused';

export interface PollingState {
  status: PollingStatus;
  intervalSec: number | null;
  consecutiveFailures: number;
  nextPollAtMs: number | null;
  backoffUntilMs: number | null;
  errorMessage: string | null;
}

export interface AppShellState {
  platform: AppPlatform;
  preview: PresencePreviewState;
  settings: ActivityToggleSettings;
  auth: AuthSessionState;
  target: TargetProfileState;
  friends: FriendPickerState;
  polling: PollingState;
  gracePeriodSec: number;
  fProviderCustomUrl: string | null;
  nxapiAuthClientId: string | null;
  zncaConsentAccepted: boolean;
  onboardingCompleted: boolean;
  discordClientId: string | null;
  update: AppUpdateState;
  popoverVisible: boolean;
  fullWindowVisible: boolean;
}
