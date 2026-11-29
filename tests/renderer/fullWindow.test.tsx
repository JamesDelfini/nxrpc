// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { NxrpcApi } from '../../src/shared/ipc';
import type { ActivityToggleSettings, AppShellState, PresencePreviewState, PreviewMode } from '../../src/shared/types';

function makeShellState(mode: PreviewMode): AppShellState {
  const baseNow = 1_700_000_000_000;
  const settings: ActivityToggleSettings = {
    publishRpc: mode !== 'paused',
    showSysDescription: true,
    showConsoleBadge: true,
    showInDock: false,
  };

  const previews: Record<PreviewMode, PresencePreviewState> = {
    live: {
      mode: 'live',
      targetName: 'Main Switch',
      platform: 'Switch 2',
      gameName: 'Mario Kart World',
      sysDescription: 'Online Knockout Tour · 24 Players',
      imageUri: null,
      startedAtEpochMs: baseNow - 90_000,
      graceRemainingSec: null,
      syncedSecondsAgo: 6,
      outgoingDiscordPayload: {
        details: 'Mario Kart World',
        state: 'Online Knockout Tour · 24 Players',
        large_image: 'switch2_default',
        status_display_type: 'Details',
      },
    },
    grace: {
      mode: 'grace',
      targetName: 'Main Switch',
      platform: 'Switch 2',
      gameName: 'Mario Kart World',
      sysDescription: 'Online Knockout Tour · 24 Players',
      imageUri: null,
      startedAtEpochMs: baseNow - 90_000,
      graceRemainingSec: 138,
      syncedSecondsAgo: 10,
      outgoingDiscordPayload: {
        details: 'Mario Kart World',
        status_display_type: 'Details',
      },
    },
    discord_offline: {
      mode: 'discord_offline',
      targetName: 'Main Switch',
      platform: 'Switch',
      gameName: 'The Legend of Zelda: Tears of the Kingdom',
      sysDescription: 'Exploring Hyrule',
      imageUri: null,
      startedAtEpochMs: baseNow - 300_000,
      graceRemainingSec: null,
      syncedSecondsAgo: 4,
      outgoingDiscordPayload: {
        queuedForDiscordReconnect: {
          details: 'The Legend of Zelda: Tears of the Kingdom',
        },
      },
    },
    paused: {
      mode: 'paused',
      targetName: 'Main Switch',
      platform: 'Switch 2',
      gameName: 'Mario Kart World',
      sysDescription: 'Online Knockout Tour · 24 Players',
      imageUri: null,
      startedAtEpochMs: baseNow - 90_000,
      graceRemainingSec: null,
      syncedSecondsAgo: 3,
      outgoingDiscordPayload: null,
    },
    idle: {
      mode: 'idle',
      targetName: 'Main Switch',
      platform: 'Switch 2',
      gameName: null,
      sysDescription: null,
      imageUri: null,
      startedAtEpochMs: null,
      graceRemainingSec: null,
      syncedSecondsAgo: 12,
      outgoingDiscordPayload: null,
    },
  };

  return {
    preview: previews[mode],
    settings,
    auth: {
      status: 'authenticated',
      hasSessionToken: true,
      pendingSystemBrowserUrl: false,
      activeFProvider: 'imink',
      watcherAccount: { country: 'US', language: 'en-US', displayName: 'Watcher' },
      errorMessage: null,
      reauthPrompt: null,
    },
    target: {
      selectedNsaId: null,
      profile: null,
      snapshot: null,
      notFoundOnFriendList: false,
    },
    friends: {
      status: 'idle',
      items: [],
      lastFetchedAtMs: null,
      errorMessage: null,
    },
    fProviderCustomUrl: null,
    popoverVisible: false,
    fullWindowVisible: true,
  };
}

function installFullStubBridge(initialMode: PreviewMode = 'live') {
  let state = makeShellState(initialMode);
  const listeners = new Set<(next: AppShellState) => void>();

  const api: NxrpcApi = {
    getShellState: vi.fn(async () => state),
    updateSettings: vi.fn(async (patch) => {
      state = {
        ...state,
        settings: { ...state.settings, ...patch },
      };
      for (const fn of listeners) fn(state);
      return state;
    }),
    pollNow: vi.fn(async () => {
      state = {
        ...state,
        preview: { ...state.preview, syncedSecondsAgo: 0 },
      };
      for (const fn of listeners) fn(state);
      return state;
    }),
    setPreviewStubMode: vi.fn(async (mode) => {
      state = makeShellState(mode);
      for (const fn of listeners) fn(state);
      return state;
    }),
    startOAuthWindow: vi.fn(async () => state),
    openOAuthSystemBrowser: vi.fn(async () => state),
    submitOAuthRedirectUrl: vi.fn(async () => state),
    retryAuthSession: vi.fn(async () => state),
    signOut: vi.fn(async () => state),
    setFProviderUrl: vi.fn(async () => state),
    refreshFriendList: vi.fn(async () => state),
    selectTargetProfile: vi.fn(async () => state),
    openFullWindow: vi.fn(async () => {}),
    hidePopover: vi.fn(async () => {}),
    quit: vi.fn(async () => {}),
    subscribe: vi.fn((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
  };

  window.nxrpc = api;
  return { api };
}

describe('Full Window shell via window.nxrpc seam', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders Live Discord Preview across all 5 PreviewModes, expands Raw RPC Payload drawer, and toggles Show in Dock', async () => {
    const user = userEvent.setup();
    const { api } = installFullStubBridge('live');

    const { container } = render(<App view="full" />);

    expect(await screen.findByRole('heading', { name: 'Live Discord Preview' })).toBeInTheDocument();
    expect(screen.getByText('Mario Kart World')).toBeInTheDocument();
    expect(screen.getByText('Live on Discord')).toBeInTheDocument();

    const drawerBtn = screen.getByRole('button', { name: /Raw RPC Payload/i });
    expect(drawerBtn).toHaveAttribute('aria-expanded', 'false');
    await user.click(drawerBtn);
    expect(drawerBtn).toHaveAttribute('aria-expanded', 'true');
    const payloadCode = screen.getByTestId('raw-rpc-payload');
    expect(payloadCode).toHaveTextContent('"details": "Mario Kart World"');
    expect(payloadCode.textContent).not.toContain('totalPlayTime');
    expect(payloadCode.textContent).not.toContain('firstPlayedAt');

    const modeButtons: Array<[RegExp, PreviewMode, string]> = [
      [/^Grace Period$/i, 'grace', 'Grace · 02:18'],
      [/^Discord Offline$/i, 'discord_offline', 'Discord Offline'],
      [/^RPC Paused$/i, 'paused', 'Paused'],
      [/^Idle$/i, 'idle', 'Idle'],
      [/^Live$/i, 'live', 'Live on Discord'],
    ];

    for (const [label, mode, expectedBadge] of modeButtons) {
      await user.click(screen.getByRole('button', { name: label }));
      expect(api.setPreviewStubMode).toHaveBeenCalledWith(mode);
      expect(screen.getByRole('status')).toHaveTextContent(expectedBadge);
    }

    await user.click(screen.getByRole('switch', { name: 'Show in Dock' }));
    expect(api.updateSettings).toHaveBeenCalledWith({ showInDock: true });

    await user.click(screen.getByRole('button', { name: /Poll Now/i }));
    expect(api.pollNow).toHaveBeenCalledTimes(1);

    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');
  });
});
