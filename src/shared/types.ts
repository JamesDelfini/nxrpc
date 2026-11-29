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

export interface AppShellState {
  preview: PresencePreviewState;
  settings: ActivityToggleSettings;
  popoverVisible: boolean;
  fullWindowVisible: boolean;
}
