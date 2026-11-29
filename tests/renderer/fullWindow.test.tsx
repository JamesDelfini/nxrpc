// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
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
    launchAtLogin: false,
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
    popoverVisible: false,
    fullWindowVisible: true,
  };
}

function installFullStubBridge(initialMode: PreviewMode = 'live', overrides: Partial<AppShellState> = {}) {
  let state: AppShellState = { ...makeShellState(initialMode), ...overrides };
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
    setFProviderUrl: vi.fn(async (url) => {
      state = { ...state, fProviderCustomUrl: url };
      for (const fn of listeners) fn(state);
      return state;
    }),
    setDiscordClientId: vi.fn(async (clientId) => {
      state = { ...state, discordClientId: clientId };
      for (const fn of listeners) fn(state);
      return state;
    }),
    setGracePeriodSec: vi.fn(async (seconds) => {
      state = { ...state, gracePeriodSec: seconds };
      for (const fn of listeners) fn(state);
      return state;
    }),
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

describe('Full Window shell via window.nxrpc seam', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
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

  it('ticks local 1-second elapsed timer and Grace countdown in Full Window, shows backoff/missing-target banners, and configures Grace Period', async () => {
    vi.useFakeTimers();
    const baseNow = 1_700_000_000_000;
    vi.setSystemTime(baseNow);

    const initial = makeShellState('grace');
    initial.preview = {
      ...initial.preview,
      startedAtEpochMs: baseNow - 90_000, // 01:30
      graceRemainingSec: 180,
      graceExpiresAtEpochMs: baseNow + 180_000,
      syncedSecondsAgo: 0,
      syncedAtEpochMs: baseNow,
    };

    const { api, pushState } = installFullStubBridge('grace', initial);
    const { container } = render(<App view="full" />);
    await act(async () => {});

    expect(screen.getByText('01:30 elapsed')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Grace · 03:00');

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('01:31 elapsed')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Grace · 02:59');

    await act(async () => {
      pushState({
        ...makeShellState('live'),
        polling: {
          status: 'backoff',
          intervalSec: 120,
          consecutiveFailures: 2,
          nextPollAtMs: baseNow + 120_000,
          backoffUntilMs: baseNow + 120_000,
          errorMessage: 'Coral /v3/Friend/List failed (HTTP 503). Retrying in 120s.',
        },
        target: {
          selectedNsaId: 'nsa-missing',
          profile: null,
          snapshot: null,
          notFoundOnFriendList: true,
        },
      });
    });

    expect(screen.getByTestId('polling-status-banner')).toHaveTextContent(/HTTP 503.*Retrying in 120s/i);
    expect(screen.getAllByText(/Target Profile not found on friend list/i).length).toBeGreaterThanOrEqual(1);

    vi.useRealTimers();
    const user = userEvent.setup();
    const graceInput = screen.getByLabelText(/Grace Period/i);
    await user.clear(graceInput);
    await user.type(graceInput, '120');
    await user.click(screen.getByRole('button', { name: /Save Grace Period/i }));
    expect(api.setGracePeriodSec).toHaveBeenCalledWith(120);
    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');
  });

  it('syncs Publish/sysDescription/Badge switches across Popover and Full Window, mirrors Raw RPC Payload across all 5 states, and configures Custom Discord Client ID', async () => {
    const user = userEvent.setup();
    const baseNow = 1_700_000_000_000;

    const buildPayloadForState = (
      mode: PreviewMode,
      settings: ActivityToggleSettings,
    ): Record<string, unknown> | null => {
      if (!settings.publishRpc || mode === 'paused' || mode === 'idle') {
        return null;
      }
      const base: Record<string, unknown> = {
        details: 'Mario Kart World',
        large_image: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        large_text: 'Mario Kart World',
        timestamps: { start: Math.floor((baseNow - 90_000) / 1000) },
        status_display_type: 'Details',
      };
      if (settings.showSysDescription) {
        base.state = 'Online Knockout Tour · 24 Players';
      }
      if (settings.showConsoleBadge) {
        base.small_image = 'badge_switch_2';
        base.small_text = 'Nintendo Switch 2';
      }
      return mode === 'discord_offline' ? { queuedForDiscordReconnect: base } : base;
    };

    const initial = makeShellState('live');
    initial.preview = {
      ...initial.preview,
      imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
      outgoingDiscordPayload: buildPayloadForState('live', initial.settings),
    };

    let currentState = initial;
    const listeners = new Set<(next: AppShellState) => void>();
    const emit = (next: AppShellState) => {
      currentState = next;
      for (const fn of listeners) fn(next);
    };

    const api: NxrpcApi = {
      getShellState: vi.fn(async () => currentState),
      updateSettings: vi.fn(async (patch) => {
        const nextSettings = { ...currentState.settings, ...patch };
        const baseMode = currentState.preview.mode === 'paused' ? 'live' : currentState.preview.mode;
        const nextMode: PreviewMode = !nextSettings.publishRpc ? 'paused' : baseMode;
        emit({
          ...currentState,
          settings: nextSettings,
          preview: {
            ...currentState.preview,
            mode: nextMode,
            outgoingDiscordPayload: buildPayloadForState(nextMode, nextSettings),
          },
        });
        return currentState;
      }),
      pollNow: vi.fn(async () => currentState),
      setPreviewStubMode: vi.fn(async (mode) => {
        const nextBase = makeShellState(mode);
        const nextSettings = { ...currentState.settings, publishRpc: mode !== 'paused' };
        emit({
          ...nextBase,
          settings: nextSettings,
          discordClientId: currentState.discordClientId,
          preview: {
            ...nextBase.preview,
            outgoingDiscordPayload: buildPayloadForState(mode, nextSettings),
          },
        });
        return currentState;
      }),
      startOAuthWindow: vi.fn(async () => currentState),
      openOAuthSystemBrowser: vi.fn(async () => currentState),
      submitOAuthRedirectUrl: vi.fn(async () => currentState),
      retryAuthSession: vi.fn(async () => currentState),
      signOut: vi.fn(async () => currentState),
      setFProviderUrl: vi.fn(async () => currentState),
      setDiscordClientId: vi.fn(async (clientId) => {
        emit({ ...currentState, discordClientId: clientId });
        return currentState;
      }),
      setGracePeriodSec: vi.fn(async () => currentState),
      refreshFriendList: vi.fn(async () => currentState),
      selectTargetProfile: vi.fn(async () => currentState),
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

    render(
      <div>
        <div data-testid="popover-mount">
          <App view="popover" />
        </div>
        <div data-testid="full-mount">
          <App view="full" />
        </div>
      </div>,
    );

    const { within } = await import('@testing-library/react');
    const popoverScope = within(screen.getByTestId('popover-mount'));
    const fullScope = within(screen.getByTestId('full-mount'));

    expect(await popoverScope.findByText('Mario Kart World')).toBeInTheDocument();
    expect(await fullScope.findByRole('heading', { name: 'Live Discord Preview' })).toBeInTheDocument();

    // Open Raw RPC Payload drawer in Full Window
    await user.click(fullScope.getByRole('button', { name: /Raw RPC Payload/i }));
    expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('"state": "Online Knockout Tour · 24 Players"');
    expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('"small_image": "badge_switch_2"');

    // Toggle Show sysDescription OFF in Popover -> updates BOTH Popover card and Full Window card + Raw RPC Payload
    await user.click(popoverScope.getByRole('switch', { name: 'Show sysDescription' }));
    expect(popoverScope.getByRole('switch', { name: 'Show sysDescription' })).toHaveAttribute('aria-checked', 'false');
    expect(fullScope.getByRole('switch', { name: 'Show sysDescription' })).toHaveAttribute('aria-checked', 'false');
    expect(fullScope.getByTestId('raw-rpc-payload').textContent).not.toContain('"state"');

    // Toggle Console Generation Badge OFF in Full Window -> updates BOTH views and removes small_image from Raw RPC Payload
    await user.click(fullScope.getByRole('switch', { name: 'Console Generation Badge' }));
    expect(popoverScope.getByRole('switch', { name: 'Console Generation Badge' })).toHaveAttribute('aria-checked', 'false');
    expect(popoverScope.queryByText('S2')).not.toBeInTheDocument();
    expect(fullScope.getByTestId('raw-rpc-payload').textContent).not.toContain('small_image');

    // Toggle Publish to Discord OFF in Popover -> both views show Paused and Raw RPC Payload becomes null
    await user.click(popoverScope.getByRole('switch', { name: 'Publish to Discord' }));
    expect(popoverScope.getByText('Paused')).toBeInTheDocument();
    expect(fullScope.getByRole('status')).toHaveTextContent('Paused');
    expect(fullScope.getByRole('switch', { name: 'Publish to Discord' })).toHaveAttribute('aria-checked', 'false');
    expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('null // No activity published to Discord');

    // Toggle Publish to Discord ON in Full Window -> both views restore Live on Discord and payload
    await user.click(fullScope.getByRole('switch', { name: 'Publish to Discord' }));
    expect(popoverScope.getByText('Live on Discord')).toBeInTheDocument();
    expect(fullScope.getByRole('status')).toHaveTextContent('Live on Discord');
    expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('"details": "Mario Kart World"');

    // Switch through Grace Period, Discord Offline, and Idle -> both views mirror state & drawer never contains playtime
    await user.click(fullScope.getByRole('button', { name: /^Discord Offline$/i }));
    expect(popoverScope.getByText('Discord Offline')).toBeInTheDocument();
    expect(fullScope.getByRole('status')).toHaveTextContent('Discord Offline');
    expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('"queuedForDiscordReconnect"');

    await user.click(fullScope.getByRole('button', { name: /^Grace Period$/i }));
    expect(popoverScope.getByText('Grace · 02:18')).toBeInTheDocument();
    expect(fullScope.getByRole('status')).toHaveTextContent('Grace · 02:18');

    await user.click(fullScope.getByRole('button', { name: /^Idle$/i }));
    expect(popoverScope.getByText('Idle')).toBeInTheDocument();
    expect(fullScope.getByRole('status')).toHaveTextContent('Idle');
    expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('null // No activity published to Discord');

    // Configure Custom Discord Client ID and reset to bundled default
    const clientIdInput = fullScope.getByLabelText(/Custom Discord Client ID/i);
    await user.type(clientIdInput, '987654321098765432');
    await user.click(fullScope.getByRole('button', { name: /Save Client ID/i }));
    expect(api.setDiscordClientId).toHaveBeenCalledWith('987654321098765432');
    expect(fullScope.getByText(/Using custom Discord Client ID: 987654321098765432/i)).toBeInTheDocument();

    const useDefaultBtns = fullScope.getAllByRole('button', { name: /Use Default/i });
    await user.click(useDefaultBtns.at(-1)!);
    expect(api.setDiscordClientId).toHaveBeenCalledWith(null);
  });

  it('renders and saves all macOS Full Window Settings (Show in Dock, Launch at Login, Grace Period, Custom f-Provider URL, Custom Discord Client ID) without exposing system toggles in Popover', async () => {
    const user = userEvent.setup();
    const { api } = installFullStubBridge('live', {
      fProviderCustomUrl: null,
      gracePeriodSec: 180,
      discordClientId: null,
    });

    render(
      <div>
        <div data-testid="popover-scope">
          <App view="popover" />
        </div>
        <div data-testid="full-scope">
          <App view="full" />
        </div>
      </div>,
    );

    const { within } = await import('@testing-library/react');
    const popoverScope = within(screen.getByTestId('popover-scope'));
    const fullScope = within(screen.getByTestId('full-scope'));

    const launchSwitch = await fullScope.findByRole('switch', { name: 'Launch at Login' });
    const dockSwitch = fullScope.getByRole('switch', { name: 'Show in Dock' });
    expect(launchSwitch).toHaveAttribute('aria-checked', 'false');
    expect(dockSwitch).toHaveAttribute('aria-checked', 'false');

    // Popover must keep only the 3 activity switches and never show Dock/Login settings
    expect(popoverScope.queryByRole('switch', { name: 'Show in Dock' })).not.toBeInTheDocument();
    expect(popoverScope.queryByRole('switch', { name: 'Launch at Login' })).not.toBeInTheDocument();

    await user.click(launchSwitch);
    expect(api.updateSettings).toHaveBeenCalledWith({ launchAtLogin: true });
    expect(launchSwitch).toHaveAttribute('aria-checked', 'true');

    await user.click(dockSwitch);
    expect(api.updateSettings).toHaveBeenCalledWith({ showInDock: true });
    expect(dockSwitch).toHaveAttribute('aria-checked', 'true');

    const fUrlInput = fullScope.getByLabelText(/Custom f-Provider URL/i);
    await user.type(fUrlInput, 'https://znca.local.example/api/znca/f');
    await user.click(fullScope.getByRole('button', { name: /Save Provider URL/i }));
    expect(api.setFProviderUrl).toHaveBeenCalledWith('https://znca.local.example/api/znca/f');
    expect(fullScope.getByText(/Using custom f provider: https:\/\/znca\.local\.example\/api\/znca\/f/i)).toBeInTheDocument();

    const graceInput = fullScope.getByLabelText(/Grace Period/i);
    await user.clear(graceInput);
    await user.type(graceInput, '240');
    await user.click(fullScope.getByRole('button', { name: /Save Grace Period/i }));
    expect(api.setGracePeriodSec).toHaveBeenCalledWith(240);

    const clientIdInput = fullScope.getByLabelText(/Custom Discord Client ID/i);
    await user.type(clientIdInput, '123456789012345678');
    await user.click(fullScope.getByRole('button', { name: /Save Client ID/i }));
    expect(api.setDiscordClientId).toHaveBeenCalledWith('123456789012345678');
  });
});
