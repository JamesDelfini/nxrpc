// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import type { AppShellState, AuthSessionState } from '../../src/shared/types';
import { installNxrpcBridge, makeAppShellState } from './helpers/nxrpcBridge';

function makeAuthShellState(
  authOverrides: Partial<AuthSessionState> = {},
  shellOverrides: Partial<AppShellState> = {},
): AppShellState {
  return makeAppShellState('idle', {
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
    ...shellOverrides,
  });
}

function installOnboardingBridge(initialState: AppShellState) {
  return installNxrpcBridge(initialState, {
    startOAuthWindow: (curr) => ({
      ...curr,
      auth: { ...curr.auth, status: 'signing_in' },
    }),
    openOAuthSystemBrowser: (curr) => ({
      ...curr,
      auth: { ...curr.auth, pendingSystemBrowserUrl: true },
    }),
    submitOAuthRedirectUrl: (curr) => ({
      ...curr,
      auth: {
        status: 'authenticated',
        hasSessionToken: true,
        pendingSystemBrowserUrl: false,
        activeFProvider: 'nxapi-znca-api',
        watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherTwo' },
        errorMessage: null,
        reauthPrompt: null,
      },
    }),
    retryAuthSession: (curr) => ({
      ...curr,
      auth: {
        status: 'authenticated',
        hasSessionToken: true,
        pendingSystemBrowserUrl: false,
        activeFProvider: 'nxapi-znca-api',
        watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherTwo' },
        errorMessage: null,
        reauthPrompt: null,
      },
    }),
    signOut: () => makeAuthShellState(),
  });
}

describe('Full Window Onboarding & Watcher Account Auth Session via window.nxrpc seam', () => {
  afterEach(() => {
    cleanup();
  });

  it('displays guided Watcher Account checklist, explicit nxapi-znca-api consent gate, Client ID input, and starts isolated OAuth sign-in after consent', async () => {
    const user = userEvent.setup();
    const { api } = installOnboardingBridge(makeAuthShellState());

    const { container } = render(<App view="full" />);

    expect(await screen.findByRole('heading', { name: /Watcher Account Setup/i })).toBeInTheDocument();
    expect(screen.getByText(/free secondary Watcher Account/i)).toBeInTheDocument();
    expect(screen.getByText(/Link it once to a Switch profile/i)).toBeInTheDocument();
    expect(screen.getByText(/Add your Target Profile as a friend/i)).toBeInTheDocument();

    const privacyNotice = screen.getByTestId('f-provider-privacy-notice');
    expect(privacyNotice).toHaveTextContent(/short-lived JWT/i);
    expect(privacyNotice).toHaveTextContent(/Coral access tokens/i);
    expect(privacyNotice).toHaveTextContent(/never.*session_token/i);
    expect(privacyNotice).toHaveTextContent(/nxapi-znca-api/i);

    const signInBtn = screen.getByRole('button', { name: /Sign In with Watcher Account/i });
    const browserBtn = screen.getByRole('button', { name: /Open in System Browser/i });
    expect(signInBtn).toBeDisabled();
    expect(browserBtn).toBeDisabled();
    expect(screen.getByTestId('consent-required-hint')).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: /consent/i }));
    expect(api.setZncaConsentAccepted).toHaveBeenCalledWith(true);
    expect(signInBtn).toBeEnabled();
    expect(browserBtn).toBeEnabled();

    const nxapiClientInput = screen.getByLabelText(/nxapi-auth Public Client ID \(free/i);
    await user.type(nxapiClientInput, 'my-public-client-123');
    await user.click(screen.getAllByRole('button', { name: /Save nxapi-auth ID/i })[0]!);
    expect(api.setNxapiAuthClientId).toHaveBeenCalledWith('my-public-client-123');

    await user.click(signInBtn);
    expect(api.startOAuthWindow).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');
  });

  it('supports system-browser fallback and manual paste of npf redirect URL to complete sign-in', async () => {
    const user = userEvent.setup();
    const { api } = installOnboardingBridge(
      makeAuthShellState({}, { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' }),
    );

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

  it('allows configuring and clearing a custom self-hosted f-provider URL in Settings and bypasses hosted consent when active', async () => {
    const user = userEvent.setup();
    const { api } = installOnboardingBridge(makeAuthShellState());

    render(<App view="full" />);

    const fInput = await screen.findByLabelText(/Custom f-Provider URL/i);
    await user.type(fInput, 'https://znca.myserver.test/api/znca/f');
    await user.click(screen.getByRole('button', { name: /Save Provider URL/i }));

    expect(api.setFProviderUrl).toHaveBeenCalledWith('https://znca.myserver.test/api/znca/f');
    expect(await screen.findByText(/Using custom f provider/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sign In with Watcher Account/i })).toBeEnabled();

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

  it('displays connected Watcher Account Auth Session with Sign Out action returning to onboarding, and surfaces re-auth prompt in popover', async () => {
    const user = userEvent.setup();
    const { api } = installOnboardingBridge(
      makeAuthShellState({
        status: 'authenticated',
        hasSessionToken: true,
        activeFProvider: 'nxapi-znca-api',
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
