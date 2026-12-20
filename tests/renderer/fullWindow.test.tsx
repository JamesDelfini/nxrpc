// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { ActivityToggleSettings, PreviewMode } from '../../src/shared/types';
import { installNxrpcBridge, makeAppShellState, makePreviewSnapshot } from './helpers/nxrpcBridge';

describe('Full Window shell via window.nxrpc seam', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders Live Discord Preview across all 5 PreviewModes pushed via window.nxrpc, expands Raw RPC Payload drawer, has no Preview Mode Stub controls, and toggles Show in Dock', async () => {
    const user = userEvent.setup();
    const { api, publish } = installNxrpcBridge(makeAppShellState('live'));

    const { container } = render(<App view="full" />);

    expect(await screen.findByRole('heading', { name: 'Live Discord Preview' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /Preview Mode Stub/i })).not.toBeInTheDocument();
    expect(screen.getByText('Mario Kart World')).toBeInTheDocument();
    expect(screen.getByText('Live on Discord')).toBeInTheDocument();

    const drawerBtn = screen.getByRole('button', { name: /Raw RPC Payload/i });
    expect(drawerBtn).toHaveAttribute('aria-expanded', 'false');
    await user.click(drawerBtn);
    expect(drawerBtn).toHaveAttribute('aria-expanded', 'true');
    const payloadCode = screen.getByTestId('raw-rpc-payload');
    expect(payloadCode).toHaveTextContent('"type": 0');
    expect(payloadCode).toHaveTextContent('"status_display_type": 2');
    expect(payloadCode).toHaveTextContent('"details": "Mario Kart World"');
    expect(payloadCode).toHaveTextContent('"assets":');
    expect(payloadCode).toHaveTextContent('"large_image": "switch2_default"');
    expect(payloadCode.textContent).not.toContain('totalPlayTime');
    expect(payloadCode.textContent).not.toContain('firstPlayedAt');

    const modeTransitions: Array<[PreviewMode, string]> = [
      ['grace', 'Grace · 02:18'],
      ['discord_offline', 'Discord Offline'],
      ['paused', 'Paused'],
      ['idle', 'Idle'],
      ['live', 'Live on Discord'],
    ];

    for (const [mode, expectedBadge] of modeTransitions) {
      await act(async () => {
        publish(makeAppShellState(mode));
      });
      expect(screen.getByRole('status')).toHaveTextContent(expectedBadge);
    }

    await user.click(screen.getByRole('switch', { name: 'Show in Dock' }));
    expect(api.updateSettings).toHaveBeenCalledWith({ showInDock: true });

    await user.click(screen.getByRole('button', { name: /Poll Now/i }));
    expect(api.pollNow).toHaveBeenCalledTimes(1);

    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');
  });

  it('ticks 1-second Play Session elapsed clock and Grace Period countdown in Full Window, shows backoff/paused/missing Target Profile banners, and configures Grace Period', async () => {
    vi.useFakeTimers();
    const baseNow = 1_700_000_000_000;
    vi.setSystemTime(baseNow);

    const initial = makeAppShellState('grace', {
      preview: makePreviewSnapshot('grace', {
        baseNow,
        overrides: {
          startedAtEpochMs: baseNow - 90_000, // 01:30
          graceRemainingSec: 180,
          graceExpiresAtEpochMs: baseNow + 180_000,
          syncedSecondsAgo: 0,
          syncedAtEpochMs: baseNow,
        },
      }),
    });

    const { api, publish } = installNxrpcBridge(initial);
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
      publish({
        ...makeAppShellState('live'),
        polling: {
          status: 'backoff',
          intervalSec: 120,
          consecutiveFailures: 2,
          nextPollAtMs: baseNow + 120_000,
          backoffUntilMs: baseNow + 120_000,
          errorMessage: 'Coral /v4/Friend/List failed (HTTP 503). Retrying in 120s.',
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

    await act(async () => {
      publish({
        ...makeAppShellState('live'),
        polling: {
          status: 'paused',
          intervalSec: null,
          consecutiveFailures: 0,
          nextPollAtMs: null,
          backoffUntilMs: null,
          errorMessage:
            'Polling paused: NSO app version mismatch or f-provider attestation error (Coral status 9403). Your session_token is preserved.',
        },
        friends: {
          status: 'error',
          items: [],
          lastFetchedAtMs: baseNow,
          errorMessage:
            'Polling paused: NSO app version mismatch or f-provider attestation error (Coral status 9403). Your session_token is preserved.',
        },
      });
    });

    expect(screen.getAllByText(/Coral status 9403/i)).toHaveLength(1);
    expect(screen.getByTestId('polling-status-banner')).toHaveTextContent(/Coral status 9403/i);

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
      const assets: Record<string, string> = {
        large_image: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        large_text: 'Mario Kart World',
      };
      const base: Record<string, unknown> = {
        type: 0,
        status_display_type: 2,
        details: 'Mario Kart World',
        timestamps: { start: Math.floor((baseNow - 90_000) / 1000) },
        assets,
      };
      if (settings.showSysDescription) {
        base.state = 'Online Knockout Tour · 24 Players';
      }
      if (settings.showGithubButton) {
        base.buttons = [{ label: 'Get nxrpc', url: 'https://github.com/JamesDelfini/nxrpc' }];
      }
      return mode === 'discord_offline' ? { queuedForDiscordReconnect: base } : base;
    };

    const initial = makeAppShellState('live', {
      preview: makePreviewSnapshot('live', {
        baseNow,
        overrides: {
          imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
          outgoingDiscordPayload: buildPayloadForState('live', makeAppShellState('live').settings),
        },
      }),
    });

    const { api, publish, getState } = installNxrpcBridge(initial, {
      updateSettings: (curr, patch) => {
        const nextSettings = { ...curr.settings, ...patch };
        const baseMode = curr.preview.mode === 'paused' ? 'live' : curr.preview.mode;
        const nextMode: PreviewMode = !nextSettings.publishRpc ? 'paused' : baseMode;
        return {
          ...curr,
          settings: nextSettings,
          preview: {
            ...curr.preview,
            mode: nextMode,
            outgoingDiscordPayload: buildPayloadForState(nextMode, nextSettings),
          },
        };
      },
    });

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

    const popoverScope = within(screen.getByTestId('popover-mount'));
    const fullScope = within(screen.getByTestId('full-mount'));

    expect(await popoverScope.findByText('Mario Kart World')).toBeInTheDocument();
    expect(await fullScope.findByRole('heading', { name: 'Live Discord Preview' })).toBeInTheDocument();

    // Open Raw RPC Payload drawer in Full Window
    await user.click(fullScope.getByRole('button', { name: /Raw RPC Payload/i }));
    expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('"type": 0');
    expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('"status_display_type": 2');
    expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('"state": "Online Knockout Tour · 24 Players"');
    expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('"https://github.com/JamesDelfini/nxrpc"');

    // Toggle Show sysDescription OFF in Popover -> updates BOTH Popover card and Full Window card + Raw RPC Payload
    await user.click(popoverScope.getByRole('switch', { name: 'Show sysDescription' }));
    expect(popoverScope.getByRole('switch', { name: 'Show sysDescription' })).toHaveAttribute('aria-checked', 'false');
    expect(fullScope.getByRole('switch', { name: 'Show sysDescription' })).toHaveAttribute('aria-checked', 'false');
    expect(fullScope.getByTestId('raw-rpc-payload').textContent).not.toContain('"state"');

    // Toggle Show GitHub Button OFF in Full Window -> updates BOTH views and removes buttons from Raw RPC Payload
    await user.click(fullScope.getByRole('switch', { name: 'Show GitHub Button' }));
    expect(popoverScope.getByRole('switch', { name: 'Show GitHub Button' })).toHaveAttribute('aria-checked', 'false');
    expect(popoverScope.queryByRole('link', { name: 'Get nxrpc' })).not.toBeInTheDocument();
    expect(fullScope.getByTestId('raw-rpc-payload').textContent).not.toContain('"buttons"');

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

    // Mirror Discord Offline, Grace Period, and Idle snapshots pushed over window.nxrpc
    for (const [mode, badge] of [
      ['discord_offline', 'Discord Offline'],
      ['grace', 'Grace · 02:18'],
      ['idle', 'Idle'],
    ] as const) {
      await act(async () => {
        const curr = getState();
        const nextBase = makeAppShellState(mode, { preview: makePreviewSnapshot(mode, { baseNow }) });
        publish({
          ...nextBase,
          settings: curr.settings,
          discordClientId: curr.discordClientId,
          preview: {
            ...nextBase.preview,
            outgoingDiscordPayload: buildPayloadForState(mode, curr.settings),
          },
        });
      });
      expect(popoverScope.getByText(badge)).toBeInTheDocument();
      expect(fullScope.getByRole('status')).toHaveTextContent(badge);
      if (mode === 'discord_offline') {
        expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('"queuedForDiscordReconnect"');
      }
    }

    expect(fullScope.getByTestId('raw-rpc-payload')).toHaveTextContent('null // No activity published to Discord');

    // Configure single Custom Discord Client ID (optional) and revert cleanly to built-in nxrpc default
    const notice = fullScope.getByTestId('discord-client-id-notice');
    expect(notice).toHaveTextContent(/Showing as nxrpc on Discord by default/i);
    expect(notice).toHaveTextContent(/Nintendo Switch 2/i);
    const rawPayloadBtn = fullScope.getByRole('button', { name: /Raw RPC Payload/i });
    expect(notice.compareDocumentPosition(rawPayloadBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(fullScope.queryByLabelText(/Nintendo Switch 2 Discord Client ID/i)).not.toBeInTheDocument();
    const discordInput = fullScope.getByLabelText(/Custom Discord Client ID/i);
    await user.type(discordInput, '987654321098765432');
    await user.click(fullScope.getByRole('button', { name: /Save Discord ID/i }));
    expect(api.setDiscordClientId).toHaveBeenCalledWith('987654321098765432');
    expect(fullScope.getByText(/Using custom Discord Client ID: 987654321098765432/i)).toBeInTheDocument();
    expect(fullScope.queryByTestId('discord-client-id-notice')).not.toBeInTheDocument();

    await user.click(fullScope.getByRole('button', { name: /Use Default \(nxrpc\)/i }));
    expect(api.setDiscordClientId).toHaveBeenCalledWith(null);
    expect(fullScope.getByTestId('discord-client-id-notice')).toBeInTheDocument();
  });

  it('renders and saves all macOS Full Window Settings (Show in Dock, Launch at Login, Grace Period, Custom f-Provider URL, single Custom Discord Client ID) without exposing system toggles in Popover', async () => {
    const user = userEvent.setup();
    const { api } = installNxrpcBridge(
      makeAppShellState('live', {
        fProviderCustomUrl: null,
        gracePeriodSec: 180,
        discordClientId: null,
      }),
    );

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

    const nxapiAuthInput = fullScope.getByLabelText(/nxapi-auth Public Client ID/i);
    await user.type(nxapiAuthInput, 'nxapi-public-client-xyz');
    await user.click(fullScope.getByRole('button', { name: /Save nxapi-auth ID/i }));
    expect(api.setNxapiAuthClientId).toHaveBeenCalledWith('nxapi-public-client-xyz');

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

    const discordInput = fullScope.getByLabelText(/Custom Discord Client ID/i);
    // Default Live Discord Preview shows nxrpc until a Custom Discord Client ID is saved
    expect(fullScope.getByText('nxrpc', { selector: '.discord-game' })).toBeInTheDocument();
    expect(popoverScope.getByText('nxrpc', { selector: '.discord-game' })).toBeInTheDocument();

    await user.type(discordInput, '123456789012345678');
    await user.click(fullScope.getByRole('button', { name: /Save Discord ID/i }));
    expect(api.setDiscordClientId).toHaveBeenCalledWith('123456789012345678');
    expect(fullScope.getByText('Nintendo Switch 2', { selector: '.discord-game' })).toBeInTheDocument();
    expect(popoverScope.getByText('Nintendo Switch 2', { selector: '.discord-game' })).toBeInTheDocument();

    const githubLink = fullScope.getByRole('link', { name: /GitHub/i });
    expect(githubLink).toHaveAttribute('href', 'https://github.com/JamesDelfini/nxrpc');
  });

  it('hides macOS-only Show in Dock on Windows while keeping Launch at Login, activity toggles, and Windows header chrome framing', async () => {
    const user = userEvent.setup();
    const { api } = installNxrpcBridge(
      makeAppShellState('live', {
        platform: 'win32',
      }),
    );

    const { container } = render(<App view="full" />);

    expect(await screen.findByRole('heading', { name: 'Activity & System Settings' })).toBeInTheDocument();
    const shell = container.querySelector('.fw-shell');
    expect(shell).toHaveAttribute('data-platform', 'win32');
    expect(shell).toHaveClass('fw-platform-win32');

    expect(screen.queryByRole('switch', { name: 'Show in Dock' })).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Publish to Discord' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Show sysDescription' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Show GitHub Button' })).toBeInTheDocument();

    const launchSwitch = screen.getByRole('switch', { name: 'Launch at Login' });
    expect(launchSwitch).toHaveAttribute('aria-checked', 'false');
    await user.click(launchSwitch);
    expect(api.updateSettings).toHaveBeenCalledWith({ launchAtLogin: true });
    expect(launchSwitch).toHaveAttribute('aria-checked', 'true');

    const headerActions = container.querySelector('.fw-header-actions') as HTMLElement;
    expect(within(headerActions).getByRole('link', { name: /GitHub/i })).toHaveAttribute(
      'href',
      'https://github.com/JamesDelfini/nxrpc',
    );
    expect(within(headerActions).getByRole('button', { name: /Poll Now/i })).toBeInTheDocument();
  });

  it('removes NXAPI_AUTH_CLIENT_ID from Settings copy, exposes collapsible nxapi-auth and Discord Application guides with bottom-aligned links, wires Live Preview jump button, and renders unofficial disclaimer footer', async () => {
    const user = userEvent.setup();
    installNxrpcBridge(
      makeAppShellState('live', {
        nxapiAuthClientId: null,
        discordClientId: null,
        onboardingCompleted: true,
      }),
    );

    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    const { container } = render(<App view="full" />);

    expect(await screen.findByRole('heading', { name: 'Activity & System Settings' })).toBeInTheDocument();

    // No NXAPI_AUTH_CLIENT_ID env var mentioned anywhere in rendered UI
    expect(container.textContent).not.toContain('NXAPI_AUTH_CLIENT_ID');
    expect(
      screen.getByText(
        'Register a free Public client at https://nxapi-auth.fancy.org.uk/oauth/clients and paste its Client ID here.',
      ),
    ).toBeInTheDocument();

    // Both collapsible guides exist and are closed by default
    const nxapiGuideToggle = screen.getByRole('button', {
      name: /How to get an nxapi-auth Public Client ID/i,
    });
    const discordGuideToggle = screen.getByRole('button', {
      name: /How to get a Custom Discord Application ID/i,
    });
    expect(nxapiGuideToggle).toHaveAttribute('aria-expanded', 'false');
    expect(discordGuideToggle).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('link', { name: /Open nxapi-auth\.fancy\.org\.uk\/oauth\/clients/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Open Discord Developer Portal/i })).not.toBeInTheDocument();

    // Expand nxapi-auth guide and verify 6-step walkthrough + bottom-aligned action link (not in title bar)
    await user.click(nxapiGuideToggle);
    expect(nxapiGuideToggle).toHaveAttribute('aria-expanded', 'true');
    const nxapiGuideBox = nxapiGuideToggle
      .closest('.settings-disclosure')
      ?.querySelector('.guide-box') as HTMLElement;
    expect(nxapiGuideBox).toBeTruthy();
    expect(nxapiGuideBox.querySelectorAll('.guide-steps li')).toHaveLength(6);
    expect(nxapiGuideBox).toHaveTextContent(/ca:gf/);
    expect(nxapiGuideBox).toHaveTextContent(/ca:er/);
    expect(nxapiGuideBox).toHaveTextContent(/ca:dr/);
    expect(nxapiGuideBox).toHaveTextContent(/Public/);
    expect(nxapiGuideBox).toHaveTextContent(
      /hidden on the main page until you create your first client/i,
    );
    const nxapiHead = nxapiGuideBox.querySelector('.guide-box-head') as HTMLElement;
    const nxapiActions = nxapiGuideBox.querySelector('.guide-box-actions') as HTMLElement;
    expect(within(nxapiHead).queryByRole('link')).not.toBeInTheDocument();
    const nxapiLink = within(nxapiActions).getByRole('link', {
      name: /Open nxapi-auth\.fancy\.org\.uk\/oauth\/clients ↗/i,
    });
    expect(nxapiLink).toHaveAttribute('href', 'https://nxapi-auth.fancy.org.uk/oauth/clients');

    // Clicking "Set up Custom Discord ID →" inside Live Preview notice expands Discord guide and scrolls
    const notice = screen.getByTestId('discord-client-id-notice');
    const jumpBtn = within(notice).getByRole('button', { name: /Set up Custom Discord ID →/i });
    await user.click(jumpBtn);

    expect(discordGuideToggle).toHaveAttribute('aria-expanded', 'true');
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest' });

    const discordGuideBox = discordGuideToggle
      .closest('.settings-disclosure')
      ?.querySelector('.guide-box') as HTMLElement;
    expect(discordGuideBox).toBeTruthy();
    expect(discordGuideBox.querySelectorAll('.guide-steps li')).toHaveLength(4);
    expect(discordGuideBox).toHaveTextContent(/No Bot user or bot token is needed/i);
    const discordHead = discordGuideBox.querySelector('.guide-box-head') as HTMLElement;
    const discordActions = discordGuideBox.querySelector('.guide-box-actions') as HTMLElement;
    expect(within(discordHead).queryByRole('link')).not.toBeInTheDocument();
    const discordLink = within(discordActions).getByRole('link', {
      name: /Open Discord Developer Portal ↗/i,
    });
    expect(discordLink).toHaveAttribute('href', 'https://discord.com/developers/applications');

    // Unofficial disclaimer footer rendered at bottom of signed-in Full Window
    expect(screen.getByText(/not affiliated with, endorsed by, or sponsored by Nintendo Co\., Ltd\. or Discord Inc\./i)).toBeInTheDocument();
    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');
  });
});
