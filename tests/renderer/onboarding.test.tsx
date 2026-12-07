// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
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
    openOAuthSystemBrowser: (curr) => ({
      ...curr,
      auth: { ...curr.auth, pendingSystemBrowserUrl: true, errorMessage: null, reauthPrompt: null },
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

  it('displays guided Watcher Account checklist, explicit nxapi-znca-api consent gate, Client ID input, and a single primary System Browser sign-in button on macOS and Windows', async () => {
    const user = userEvent.setup();

    for (const platform of ['darwin', 'win32'] as const) {
      cleanup();
      const { api } = installOnboardingBridge(makeAuthShellState({}, { platform }));

      const { container } = render(<App view="full" />);

      expect(await screen.findByRole('heading', { name: /Watcher Account Setup/i })).toBeInTheDocument();
      expect(screen.getByText('Setup Required')).toBeInTheDocument();
      expect(screen.getByText(/free secondary Watcher Account/i)).toBeInTheDocument();
      expect(screen.getByText(/Link it once to a Switch profile/i)).toBeInTheDocument();
      expect(screen.getByText(/Add your Target Profile as a friend/i)).toBeInTheDocument();

      const privacyNotice = screen.getByTestId('f-provider-privacy-notice');
      expect(privacyNotice).toHaveTextContent(/short-lived JWT/i);
      expect(privacyNotice).toHaveTextContent(/Coral access tokens/i);
      expect(privacyNotice).toHaveTextContent(/never.*session_token/i);
      expect(privacyNotice).toHaveTextContent(/nxapi-znca-api/i);

      const signInBtn = screen.getByRole('button', {
        name: 'Sign In with Browser (Watcher Account) ↗',
      });
      expect(signInBtn).toHaveClass('fw-primary-btn');
      expect(signInBtn).toBeDisabled();
      expect(screen.queryByRole('button', { name: /Sign In with Watcher Account/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Open in System Browser/i })).not.toBeInTheDocument();
      expect(screen.getByTestId('consent-required-hint')).toBeInTheDocument();

      await user.click(screen.getByRole('checkbox', { name: /consent/i }));
      expect(api.setZncaConsentAccepted).toHaveBeenCalledWith(true);
      expect(signInBtn).toBeEnabled();

      const nxapiClientInput = screen.getByLabelText(/nxapi-auth Public Client ID \(free/i);
      await user.type(nxapiClientInput, 'my-public-client-123');
      await user.click(screen.getAllByRole('button', { name: /Save nxapi-auth ID/i })[0]!);
      expect(api.setNxapiAuthClientId).toHaveBeenCalledWith('my-public-client-123');

      await user.click(signInBtn);
      expect(api.openOAuthSystemBrowser).toHaveBeenCalledTimes(1);
      expect(container.textContent).not.toContain('totalPlayTime');
      expect(container.textContent).not.toContain('firstPlayedAt');
    }
  });

  it('transitions to Waiting for Browser guidance with an inline info banner and re-clickable Reopen Browser primary button', async () => {
    const user = userEvent.setup();
    const { api } = installOnboardingBridge(
      makeAuthShellState({}, { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' }),
    );

    render(<App view="full" />);

    expect(await screen.findByText('Setup Required')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Sign In with Browser (Watcher Account) ↗' }),
    );
    expect(api.openOAuthSystemBrowser).toHaveBeenCalledTimes(1);

    expect(screen.getByText('Waiting for Browser')).toBeInTheDocument();
    expect(screen.queryByText('Setup Required')).not.toBeInTheDocument();

    const reopenBtn = screen.getByRole('button', {
      name: 'Reopen Browser (Watcher Account) ↗',
    });
    expect(reopenBtn).toHaveClass('fw-primary-btn');
    expect(reopenBtn).toBeEnabled();

    const waitingBanner = screen.getByRole('status');
    expect(waitingBanner).toHaveClass('fw-alert', 'info');
    expect(waitingBanner).toHaveTextContent(
      'Browser opened — sign in with your Watcher Account and click Select this account. nxrpc will finish automatically, or right-click that button, copy the link, and paste it below.',
    );

    const fallbackInput = screen.getByLabelText(/Paste Redirect URL/i);
    expect(reopenBtn.compareDocumentPosition(waitingBanner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(waitingBanner.compareDocumentPosition(fallbackInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(reopenBtn);
    expect(api.openOAuthSystemBrowser).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Waiting for Browser')).toBeInTheDocument();
  });

  it('disables the primary button as Completing Sign-In…, shows Signing In… badge, and hides the waiting banner during token exchange', async () => {
    const { publish } = installOnboardingBridge(
      makeAuthShellState(
        { status: 'unauthenticated', pendingSystemBrowserUrl: true },
        { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' },
      ),
    );

    render(<App view="full" />);

    expect(await screen.findByText('Waiting for Browser')).toBeInTheDocument();
    expect(screen.getByRole('status')).toBeInTheDocument();

    await act(async () => {
      publish(
        makeAuthShellState(
          { status: 'signing_in', pendingSystemBrowserUrl: false },
          { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' },
        ),
      );
    });

    expect(screen.getByText('Signing In…')).toBeInTheDocument();
    expect(screen.queryByText('Waiting for Browser')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    const completingBtn = screen.getByRole('button', { name: 'Completing Sign-In…' });
    expect(completingBtn).toHaveClass('fw-primary-btn');
    expect(completingBtn).toBeDisabled();

    // Even if pendingSystemBrowserUrl remained true while signing_in, signing_in takes precedence
    await act(async () => {
      publish(
        makeAuthShellState(
          { status: 'signing_in', pendingSystemBrowserUrl: true },
          { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' },
        ),
      );
    });

    expect(screen.getByText('Signing In…')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Completing Sign-In…' })).toBeDisabled();
  });

  it('keeps the relabeled Manual Fallback redirect URL form always visible, preserves waiting state on validation error, and completes sign-in into Live Discord Preview', async () => {
    const user = userEvent.setup();
    const { api, publish } = installOnboardingBridge(
      makeAuthShellState({}, { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' }),
    );

    render(<App view="full" />);

    const urlInput = await screen.findByLabelText(
      "Manual Fallback: Paste Redirect URL (if your browser didn't return automatically)",
    );
    expect(urlInput).toBeVisible();
    expect(urlInput).toBeEnabled();

    const signInBtn = screen.getByRole('button', {
      name: 'Sign In with Browser (Watcher Account) ↗',
    });
    await user.click(signInBtn);
    expect(api.openOAuthSystemBrowser).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Waiting for Browser')).toBeInTheDocument();

    // Validation error while waiting keeps the waiting banner and Reopen Browser button active
    await act(async () => {
      publish(
        makeAuthShellState(
          {
            status: 'unauthenticated',
            pendingSystemBrowserUrl: true,
            errorMessage: 'OAuth state mismatch. Please paste the redirect URL from the latest sign-in attempt.',
          },
          { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' },
        ),
      );
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/OAuth state mismatch/i);
    expect(screen.getByText('Waiting for Browser')).toBeInTheDocument();
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Reopen Browser (Watcher Account) ↗' }),
    ).toBeEnabled();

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
    expect(
      screen.getByRole('button', { name: 'Sign In with Browser (Watcher Account) ↗' }),
    ).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /Use Default/i }));
    expect(api.setFProviderUrl).toHaveBeenCalledWith(null);
  });

  it('surfaces Re-authenticate Watcher Account, vault unavailability, and transient outage retry without losing session_token', async () => {
    const user = userEvent.setup();
    const { api, publish } = installOnboardingBridge(
      makeAuthShellState(
        {
          status: 'reauth_required',
          reauthPrompt: 'Re-authenticate Watcher Account',
          errorMessage: 'Keychain decryption failed for the stored Auth Session.',
        },
        { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' },
      ),
    );

    render(<App view="full" />);

    const reauthAlert = await screen.findByText('Re-authenticate Watcher Account');
    expect(reauthAlert).toBeInTheDocument();
    expect(screen.getByText(/Keychain decryption failed/i)).toBeInTheDocument();

    const reauthSignInBtn = screen.getByRole('button', {
      name: 'Sign In with Browser (Watcher Account) ↗',
    });
    expect(
      reauthAlert.compareDocumentPosition(reauthSignInBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(reauthSignInBtn);
    expect(api.openOAuthSystemBrowser).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Waiting for Browser')).toBeInTheDocument();

    await act(async () => {
      publish(
        makeAuthShellState({
          status: 'transient_error',
          hasSessionToken: true,
          errorMessage: 'All f-token providers failed. Your session_token is preserved — retry later.',
        }),
      );
    });

    expect(await screen.findByText(/session_token is preserved/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry Sign-In/i }));
    expect(api.retryAuthSession).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('heading', { name: /Live Discord Preview/i })).toBeInTheDocument();

    await act(async () => {
      publish(
        makeAuthShellState(
          {
            status: 'vault_unavailable',
            errorMessage: 'macOS Keychain encryption is unavailable. Refusing plaintext credential storage.',
          },
          { zncaConsentAccepted: true },
        ),
      );
    });
    expect(await screen.findByText(/Refusing plaintext credential storage/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Sign In with Browser (Watcher Account) ↗' }),
    ).toBeDisabled();
    expect(
      screen.getByLabelText(
        "Manual Fallback: Paste Redirect URL (if your browser didn't return automatically)",
      ),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: /Complete Sign-In/i })).toBeDisabled();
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
    expect(screen.getByText('Setup Required')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Sign In with Browser (Watcher Account) ↗' }),
    ).toBeInTheDocument();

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
