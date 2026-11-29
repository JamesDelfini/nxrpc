// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { NxrpcApi } from '../../src/shared/ipc';
import type { AppShellState, AuthSessionState } from '../../src/shared/types';

function makeAuthShellState(
  authOverrides: Partial<AuthSessionState> = {},
  shellOverrides: Partial<AppShellState> = {},
): AppShellState {
  return {
    preview: {
      mode: 'idle',
      targetName: 'Target Profile',
      platform: null,
      gameName: null,
      sysDescription: null,
      imageUri: null,
      startedAtEpochMs: null,
      graceRemainingSec: null,
      syncedSecondsAgo: 0,
      outgoingDiscordPayload: null,
    },
    settings: {
      publishRpc: true,
      showSysDescription: true,
      showConsoleBadge: true,
      showInDock: false,
      launchAtLogin: false,
    },
    auth: {
      status: 'unauthenticated',
      hasSessionToken: false,
      pendingSystemBrowserUrl: false,
      activeFProvider: null,
      watcherAccount: null,
      errorMessage: null,
      reauthPrompt: null,
      ...authOverrides,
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
    ...shellOverrides,
  };
}

function installOnboardingBridge(initialState: AppShellState) {
  let state = initialState;
  const listeners = new Set<(next: AppShellState) => void>();

  const publish = (next: AppShellState) => {
    state = next;
    for (const fn of listeners) fn(next);
  };

  const api: NxrpcApi = {
    getShellState: vi.fn(async () => state),
    updateSettings: vi.fn(async (patch) => {
      publish({ ...state, settings: { ...state.settings, ...patch } });
      return state;
    }),
    pollNow: vi.fn(async () => state),
    setPreviewStubMode: vi.fn(async () => state),
    startOAuthWindow: vi.fn(async () => {
      publish({
        ...state,
        auth: { ...state.auth, status: 'signing_in' },
      });
      return state;
    }),
    openOAuthSystemBrowser: vi.fn(async () => {
      publish({
        ...state,
        auth: { ...state.auth, pendingSystemBrowserUrl: true },
      });
      return state;
    }),
    submitOAuthRedirectUrl: vi.fn(async () => {
      publish({
        ...state,
        auth: {
          status: 'authenticated',
          hasSessionToken: true,
          pendingSystemBrowserUrl: false,
          activeFProvider: 'imink',
          watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherTwo' },
          errorMessage: null,
          reauthPrompt: null,
        },
      });
      return state;
    }),
    retryAuthSession: vi.fn(async () => {
      publish({
        ...state,
        auth: {
          status: 'authenticated',
          hasSessionToken: true,
          pendingSystemBrowserUrl: false,
          activeFProvider: 'nxapi-znca-api',
          watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherTwo' },
          errorMessage: null,
          reauthPrompt: null,
        },
      });
      return state;
    }),
    signOut: vi.fn(async () => {
      publish(makeAuthShellState());
      return state;
    }),
    setFProviderUrl: vi.fn(async (url) => {
      publish({
        ...state,
        fProviderCustomUrl: url,
      });
      return state;
    }),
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
  return { api, publish };
}

describe('Full Window Onboarding & Watcher Account Auth via window.nxrpc seam', () => {
  afterEach(() => {
    cleanup();
  });

  it('displays guided Watcher Account checklist, explicit f-provider privacy notice, and starts isolated OAuth sign-in', async () => {
    const user = userEvent.setup();
    const { api } = installOnboardingBridge(makeAuthShellState());

    const { container } = render(<App view="full" />);

    expect(await screen.findByRole('heading', { name: /Watcher Account Setup/i })).toBeInTheDocument();
    expect(screen.getByText(/free secondary Watcher Account/i)).toBeInTheDocument();
    expect(screen.getByText(/Link it once to a Switch profile/i)).toBeInTheDocument();
    expect(screen.getByText(/Add your main Switch as a friend/i)).toBeInTheDocument();

    const privacyNotice = screen.getByTestId('f-provider-privacy-notice');
    expect(privacyNotice).toHaveTextContent(/short-lived JWT/i);
    expect(privacyNotice).toHaveTextContent(/timestamps/i);
    expect(privacyNotice).toHaveTextContent(/request IDs/i);
    expect(privacyNotice).toHaveTextContent(/never.*session_token/i);

    await user.click(screen.getByRole('button', { name: /Sign In with Watcher Account/i }));
    expect(api.startOAuthWindow).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');
  });

  it('supports system-browser fallback and manual paste of npf redirect URL to complete sign-in', async () => {
    const user = userEvent.setup();
    const { api } = installOnboardingBridge(makeAuthShellState());

    render(<App view="full" />);

    expect(await screen.findByRole('button', { name: /Open in System Browser/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Open in System Browser/i }));
    expect(api.openOAuthSystemBrowser).toHaveBeenCalledTimes(1);

    const urlInput = screen.getByLabelText(/Paste Redirect URL/i);
    await user.type(urlInput, 'npf71b963c1b7b6d119://auth#session_token_code=code-1&state=state-1');
    await user.click(screen.getByRole('button', { name: /Complete Sign-In/i }));

    expect(api.submitOAuthRedirectUrl).toHaveBeenCalledWith(
      'npf71b963c1b7b6d119://auth#session_token_code=code-1&state=state-1',
    );
    expect(await screen.findByRole('heading', { name: /Live Discord Preview/i })).toBeInTheDocument();
  });

  it('allows configuring and clearing a custom self-hosted f-provider URL in Settings', async () => {
    const user = userEvent.setup();
    const { api } = installOnboardingBridge(makeAuthShellState());

    render(<App view="full" />);

    const fInput = await screen.findByLabelText(/Custom f-Provider URL/i);
    await user.type(fInput, 'https://znca.myserver.test/api/znca/f');
    await user.click(screen.getByRole('button', { name: /Save Provider URL/i }));

    expect(api.setFProviderUrl).toHaveBeenCalledWith('https://znca.myserver.test/api/znca/f');
    expect(await screen.findByText(/Using custom f provider/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Use Default/i }));
    expect(api.setFProviderUrl).toHaveBeenCalledWith(null);
  });

  it('surfaces Re-authenticate Watcher Account, vault unavailability, and transient outage retry without losing session_token', async () => {
    const user = userEvent.setup();
    const { api, publish } = installOnboardingBridge(
      makeAuthShellState({
        status: 'reauth_required',
        reauthPrompt: 'Re-authenticate Watcher Account',
        errorMessage: 'Keychain decryption failed for the stored Auth Session.',
      }),
    );

    render(<App view="full" />);

    expect(await screen.findByText('Re-authenticate Watcher Account')).toBeInTheDocument();
    expect(screen.getByText(/Keychain decryption failed/i)).toBeInTheDocument();

    publish(
      makeAuthShellState({
        status: 'transient_error',
        hasSessionToken: true,
        errorMessage: 'All f-token providers failed. Your session_token is preserved — retry later.',
      }),
    );

    expect(await screen.findByText(/session_token is preserved/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry Sign-In/i }));
    expect(api.retryAuthSession).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('heading', { name: /Live Discord Preview/i })).toBeInTheDocument();

    publish(
      makeAuthShellState({
        status: 'vault_unavailable',
        errorMessage: 'macOS Keychain encryption is unavailable. Refusing plaintext credential storage.',
      }),
    );
    expect(await screen.findByText(/Refusing plaintext credential storage/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sign In with Watcher Account/i })).toBeDisabled();
  });

  it('displays connected Watcher Account status with Sign Out action returning to onboarding, and surfaces re-auth prompt in popover', async () => {
    const user = userEvent.setup();
    const { api } = installOnboardingBridge(
      makeAuthShellState({
        status: 'authenticated',
        hasSessionToken: true,
        activeFProvider: 'imink',
        watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherTwo' },
      }),
    );

    render(<App view="full" />);

    expect(await screen.findByText(/WatcherTwo/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Sign Out/i }));
    expect(api.signOut).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('heading', { name: /Watcher Account Setup/i })).toBeInTheDocument();

    cleanup();
    const reauthBridge = installOnboardingBridge(
      makeAuthShellState({
        status: 'reauth_required',
        reauthPrompt: 'Re-authenticate Watcher Account',
      }),
    );
    render(<App view="popover" />);
    const promptBtn = await screen.findByRole('button', { name: /Re-authenticate Watcher Account/i });
    await user.click(promptBtn);
    expect(reauthBridge.api.openFullWindow).toHaveBeenCalledTimes(1);
  });
});
