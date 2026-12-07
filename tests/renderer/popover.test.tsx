// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { ActivityToggleSettings, AppShellState, PresencePreviewState, PreviewMode } from '../../src/shared/types';
import { installNxrpcBridge, makeAppShellState, makePreviewSnapshot } from './helpers/nxrpcBridge';

function makePopoverState(
  mode: PreviewMode,
  overrides: {
    preview?: Partial<PresencePreviewState>;
    settings?: Partial<ActivityToggleSettings>;
  } = {},
): AppShellState {
  const baseNow = 1_700_000_000_000;
  const modeSpecificOverrides: Record<PreviewMode, Partial<PresencePreviewState>> = {
    live: { startedAtEpochMs: baseNow - 65_000, syncedSecondsAgo: 8 },
    grace: { startedAtEpochMs: baseNow - 125_000, graceRemainingSec: 138, syncedSecondsAgo: 12 },
    discord_offline: { startedAtEpochMs: baseNow - 3_661_000, syncedSecondsAgo: 5 },
    paused: { startedAtEpochMs: baseNow - 65_000, syncedSecondsAgo: 4 },
    idle: { syncedSecondsAgo: 15 },
  };
  const base = makeAppShellState(mode, { popoverVisible: true, fullWindowVisible: false });
  return {
    ...base,
    settings: { ...base.settings, ...overrides.settings },
    preview: makePreviewSnapshot(mode, {
      baseNow,
      overrides: { ...modeSpecificOverrides[mode], ...overrides.preview },
    }),
  };
}

describe('Variant B Popover via window.nxrpc seam', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders Live state with Discord Card First layout, console badge, 1s ticking Play Session clock, and footer actions', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    installNxrpcBridge(makePopoverState('live'));

    render(<App view="popover" />);
    await act(async () => {});

    expect(screen.getByText('Mario Kart World')).toBeInTheDocument();
    expect(screen.getByText('Live on Discord')).toBeInTheDocument();
    expect(screen.getByText('nxrpc', { selector: '.discord-game' })).toBeInTheDocument();
    expect(screen.getByText('Online Knockout Tour · 24 Players')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get nxrpc' })).toHaveAttribute(
      'href',
      'https://github.com/JamesDelfini/nxrpc',
    );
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
    installNxrpcBridge(makePopoverState(mode));

    const { container } = render(<App view="popover" />);

    expect(await screen.findByText(expectedTitle)).toBeInTheDocument();
    expect(screen.getByText(expectedBadge)).toBeInTheDocument();
    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');
  });

  it('invokes window.nxrpc controls, toggles switches, handles ⌘O / Escape, and updates on pushed state', async () => {
    const user = userEvent.setup();
    const { api, publish } = installNxrpcBridge(makePopoverState('live'));

    render(<App view="popover" />);
    expect(await screen.findByText('Mario Kart World')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Poll Now' }));
    expect(api.pollNow).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Synced 0s ago/)).toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Show sysDescription' }));
    expect(api.updateSettings).toHaveBeenCalledWith({ showSysDescription: false });
    expect(screen.getByText('nxrpc', { selector: '.discord-game' })).toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Show GitHub Button' }));
    expect(api.updateSettings).toHaveBeenCalledWith({ showGithubButton: false });
    expect(screen.queryByRole('link', { name: 'Get nxrpc' })).not.toBeInTheDocument();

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
      publish(makePopoverState('discord_offline'));
    });
    expect(screen.getByText('The Legend of Zelda: Tears of the Kingdom')).toBeInTheDocument();
    expect(screen.getByText('Discord Offline')).toBeInTheDocument();
  });

  it('ticks Grace Period countdown and Play Session elapsed clock every second, and surfaces backoff and Target Profile not found banners', async () => {
    vi.useFakeTimers();
    const baseNow = 1_700_000_000_000;
    vi.setSystemTime(baseNow);

    const { api, publish } = installNxrpcBridge(
      makePopoverState('grace', {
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
      publish({
        ...makePopoverState('live'),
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
      publish({
        ...makePopoverState('idle'),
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
    const { publish } = installNxrpcBridge(
      makePopoverState('live', {
        preview: {
          imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        },
      }),
    );

    render(<App view="popover" />);
    const img = (await screen.findByRole('img', { name: 'Mario Kart World' })) as HTMLImageElement;
    expect(img.src).toBe('https://img-eshop.cdn.nintendo.net/i/mkw.jpg');

    await act(async () => {
      publish(
        makePopoverState('live', {
          preview: {
            imageUri: 'http://insecure.example.com/mkw.jpg',
          },
        }),
      );
    });
    expect(screen.queryByRole('img', { name: 'Mario Kart World' })).not.toBeInTheDocument();
  });

  it('renders Ctrl+O shortcut hint on Windows and triggers Open Full Window on Ctrl+O', async () => {
    const user = userEvent.setup();
    const { api } = installNxrpcBridge({
      ...makePopoverState('live'),
      platform: 'win32',
    });

    render(<App view="popover" />);

    const openBtn = await screen.findByRole('button', { name: /Open Full Window/i });
    expect(openBtn).toHaveTextContent('Ctrl+O');
    expect(openBtn).not.toHaveTextContent('⌘O');

    await user.keyboard('{Control>}o{/Control}');
    expect(api.openFullWindow).toHaveBeenCalledTimes(1);
  });

  it('renders OS-accurate credential encryption unavailable banner on win32 and darwin', async () => {
    const winState = makePopoverState('idle');
    installNxrpcBridge({
      ...winState,
      platform: 'win32',
      auth: {
        ...winState.auth,
        status: 'vault_unavailable',
        errorMessage: 'Windows credential encryption is unavailable. Refusing plaintext credential storage.',
      },
    });

    render(<App view="popover" />);
    const winBanner = await screen.findByRole('button', {
      name: /Windows credential encryption unavailable/i,
    });
    expect(winBanner).toBeInTheDocument();
    expect(winBanner.textContent).not.toMatch(/keychain/i);

    cleanup();
    const macState = makePopoverState('idle');
    installNxrpcBridge({
      ...macState,
      platform: 'darwin',
      auth: {
        ...macState.auth,
        status: 'vault_unavailable',
        errorMessage: 'macOS Keychain encryption is unavailable. Refusing plaintext credential storage.',
      },
    });

    render(<App view="popover" />);
    expect(
      await screen.findByRole('button', { name: /macOS Keychain encryption unavailable/i }),
    ).toBeInTheDocument();
  });
});
