import type { ActivityToggleSettings, AppShellState, PreviewMode } from './types';

export const IPC_CHANNELS = {
  GET_SHELL_STATE: 'nxrpc:get-shell-state',
  UPDATE_SETTINGS: 'nxrpc:update-settings',
  POLL_NOW: 'nxrpc:poll-now',
  SET_PREVIEW_STUB_MODE: 'nxrpc:set-preview-stub-mode',
  OPEN_FULL_WINDOW: 'nxrpc:open-full-window',
  HIDE_POPOVER: 'nxrpc:hide-popover',
  QUIT_APP: 'nxrpc:quit-app',
  SHELL_STATE_CHANGED: 'nxrpc:shell-state-changed',
} as const;

export interface NxrpcApi {
  getShellState: () => Promise<AppShellState>;
  updateSettings: (patch: Partial<ActivityToggleSettings>) => Promise<AppShellState>;
  pollNow: () => Promise<AppShellState>;
  setPreviewStubMode: (mode: PreviewMode) => Promise<AppShellState>;
  openFullWindow: () => Promise<void>;
  hidePopover: () => Promise<void>;
  quit: () => Promise<void>;
  subscribe: (listener: (state: AppShellState) => void) => () => void;
}
