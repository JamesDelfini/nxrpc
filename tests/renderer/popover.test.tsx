// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { NxrpcApi } from '../../src/shared/ipc';
import type { ActivityToggleSettings, AppShellState, PresencePreviewState, PreviewMode } from '../../src/shared/types';

function makeShellState(
  mode: PreviewMode,
  overrides: {
    preview?: Partial<PresencePreviewState>;
    settings?: Partial<ActivityToggleSettings>;
  } = {},
): AppShellState {
  const baseNow = 1_700_000_000_000;
  const settings: ActivityToggleSettings = {
    publishRpc: mode !== 'paused',
    showSysDescription: true,
    showConsoleBadge: true,
    showInDock: false,
    launchAtLogin: false,
    ...overrides.settings,
  };

  const defaultsByMode: Record<PreviewMode, PresencePreviewState> = {
    live: {
      mode: 'live',
      targetName: 'Main Switch',
      platform: 'Switch 2',
      gameName: 'Mario Kart World',
      sysDescription: 'Online Knockout Tour · 24 Players',
      imageUri: null,
      startedAtEpochMs: baseNow - 65_000, // 01:05
      graceRemainingSec: null,
      syncedSecondsAgo: 8,
      outgoingDiscordPayload: { details: 'Mario Kart World' },
    },
    grace: {
      mode: 'grace',
      targetName: 'Main Switch',
      platform: 'Switch 2',
      gameName: 'Mario Kart World',
      sysDescription: 'Online Knockout Tour · 24 Players',
      imageUri: null,
      startedAtEpochMs: baseNow - 125_000, // 02:05
      graceRemainingSec: 138, // 02:18
      syncedSecondsAgo: 12,
      outgoingDiscordPayload: { details: 'Mario Kart World' },
    },
    discord_offline: {
      mode: 'discord_offline',
      targetName: 'Main Switch',
      platform: 'Switch',
      gameName: 'The Legend of Zelda: Tears of the Kingdom',
      sysDescription: 'Exploring Hyrule',
      imageUri: null,
      startedAtEpochMs: baseNow - 3_661_000, // 01:01:01
      graceRemainingSec: null,
      syncedSecondsAgo: 5,
      outgoingDiscordPayload: { queuedForDiscordReconnect: { details: 'The Legend of Zelda: Tears of the Kingdom' } },
    },
    paused: {
      mode: 'paused',
      targetName: 'Main Switch',
      platform: 'Switch 2',
      gameName: 'Mario Kart World',
      sysDescription: 'Online Knockout Tour · 24 Players',
      imageUri: null,
      startedAtEpochMs: baseNow - 65_000,
      graceRemainingSec: null,
      syncedSecondsAgo: 4,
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
      syncedSecondsAgo: 15,
      outgoingDiscordPayload: null,
    },
  };

  return {
    preview: { ...defaultsByMode[mode], ...overrides.preview },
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
    polling: {
      status: 'idle',
      intervalSec: null,
      consecutiveFailures: 0,
      nextPollAtMs: null,
      backoffUntilMs: null,
      errorMessage: null,
    },
    gracePeriodSec: 180,
    fProviderCustomUrl: null,
    discordClientId: null,
    popoverVisible: true,
    fullWindowVisible: false,
  };
}

function installStubBridge(initialState: AppShellState) {
  let state = initialState;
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
    setDiscordClientId: vi.fn(async () => state),
    setGracePeriodSec: vi.fn(async () => state),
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
  return {
    api,
    pushState: (next: AppShellState) => {
      state = next;
      for (const fn of listeners) fn(next);
    },
  };
}

describe('Variant B Popover via window.nxrpc seam', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders Live state with Discord Card First layout, console badge, 1s ticking timer, and footer actions', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    installStubBridge(makeShellState('live'));

    render(<App view="popover" />);
    await act(async () => {});

    expect(screen.getByText('Mario Kart World')).toBeInTheDocument();
    expect(screen.getByText('Live on Discord')).toBeInTheDocument();
    expect(screen.getByText('Online Knockout Tour · 24 Players')).toBeInTheDocument();
    expect(screen.getByText('S2')).toBeInTheDocument();
    expect(screen.getByText('01:05 elapsed')).toBeInTheDocument();
    expect(screen.getByText(/Synced 8s ago/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Open Full Window/i })).toHaveTextContent('⌘O');
    expect(screen.getByRole('button', { name: /^Quit$/i })).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('01:06 elapsed')).toBeInTheDocument();
  });

  it.each<[PreviewMode, string, string]>([
    ['grace', 'Grace · 02:18', 'Mario Kart World'],
    ['discord_offline', 'Discord Offline', 'The Legend of Zelda: Tears of the Kingdom'],
    ['paused', 'Paused', 'Mario Kart World'],
    ['idle', 'Idle', 'Not in a game'],
  ])('renders %s PreviewMode state accurately without playtime fields', async (mode, expectedBadge, expectedTitle) => {
    installStubBridge(makeShellState(mode));

    const { container } = render(<App view="popover" />);

    expect(await screen.findByText(expectedTitle)).toBeInTheDocument();
    expect(screen.getByText(expectedBadge)).toBeInTheDocument();
    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');
  });

  it('invokes window.nxrpc controls, toggles switches, handles ⌘O / Escape, and updates on pushed state', async () => {
    const user = userEvent.setup();
    const { api, pushState } = installStubBridge(makeShellState('live'));

    render(<App view="popover" />);
    expect(await screen.findByText('Mario Kart World')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Poll Now' }));
    expect(api.pollNow).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Synced 0s ago/)).toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Show sysDescription' }));
    expect(api.updateSettings).toHaveBeenCalledWith({ showSysDescription: false });
    expect(screen.getByText('Nintendo Switch 2')).toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Console Generation Badge' }));
    expect(api.updateSettings).toHaveBeenCalledWith({ showConsoleBadge: false });
    expect(screen.queryByText('S2')).not.toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Publish to Discord' }));
    expect(api.updateSettings).toHaveBeenCalledWith({ publishRpc: false });

    await user.click(screen.getByRole('button', { name: /Open Full Window/i }));
    expect(api.openFullWindow).toHaveBeenCalledTimes(1);

    await user.keyboard('{Meta>}o{/Meta}');
    expect(api.openFullWindow).toHaveBeenCalledTimes(2);

    await user.keyboard('{Escape}');
    expect(api.hidePopover).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /^Quit$/i }));
    expect(api.quit).toHaveBeenCalledTimes(1);

    await act(async () => {
      pushState(makeShellState('discord_offline'));
    });
    expect(screen.getByText('The Legend of Zelda: Tears of the Kingdom')).toBeInTheDocument();
    expect(screen.getByText('Discord Offline')).toBeInTheDocument();
  });

  it('ticks Grace Period countdown and elapsed timer every second, and surfaces backoff and Target Profile not found banners', async () => {
    vi.useFakeTimers();
    const baseNow = 1_700_000_000_000;
    vi.setSystemTime(baseNow);

    const { api, pushState } = installStubBridge(
      makeShellState('grace', {
        preview: {
          startedAtEpochMs: baseNow - 125_000, // 02:05
          graceRemainingSec: 180,
          graceExpiresAtEpochMs: baseNow + 180_000, // 03:00
          syncedSecondsAgo: 0,
          syncedAtEpochMs: baseNow,
        },
      }),
    );

    const { container } = render(<App view="popover" />);
    await act(async () => {});

    expect(screen.getByText('02:05 elapsed')).toBeInTheDocument();
    expect(screen.getByText('Grace · 03:00')).toBeInTheDocument();
    expect(screen.getByText(/Synced 0s ago/)).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('02:06 elapsed')).toBeInTheDocument();
    expect(screen.getByText('Grace · 02:59')).toBeInTheDocument();
    expect(screen.getByText(/Synced 1s ago/)).toBeInTheDocument();

    await act(async () => {
      pushState({
        ...makeShellState('live'),
        polling: {
          status: 'backoff',
          intervalSec: 60,
          consecutiveFailures: 1,
          nextPollAtMs: baseNow + 60_000,
          backoffUntilMs: baseNow + 60_000,
          errorMessage: 'Rate limited by Nintendo (HTTP 429). Retrying in 60s.',
        },
      });
    });
    expect(screen.getByRole('button', { name: /Rate limited by Nintendo \(HTTP 429\)/i })).toBeInTheDocument();

    await act(async () => {
      pushState({
        ...makeShellState('idle'),
        target: {
          selectedNsaId: 'nsa-missing',
          profile: null,
          snapshot: null,
          notFoundOnFriendList: true,
        },
      });
    });
    const missingBanner = screen.getByRole('button', { name: /Target Profile not found on friend list/i });
    expect(missingBanner).toHaveTextContent('Target Profile not found on friend list');
    missingBanner.click();
    expect(api.openFullWindow).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');
  });

  it('renders https artwork img and falls back safely when imageUri is non-https', async () => {
    const { pushState } = installStubBridge(
      makeShellState('live', {
        preview: {
          imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        },
      }),
    );

    render(<App view="popover" />);
    const img = (await screen.findByRole('img', { name: 'Mario Kart World' })) as HTMLImageElement;
    expect(img.src).toBe('https://img-eshop.cdn.nintendo.net/i/mkw.jpg');

    await act(async () => {
      pushState(
        makeShellState('live', {
          preview: {
            imageUri: 'http://insecure.example.com/mkw.jpg',
          },
        }),
      );
    });
    expect(screen.queryByRole('img', { name: 'Mario Kart World' })).not.toBeInTheDocument();
  });
});
