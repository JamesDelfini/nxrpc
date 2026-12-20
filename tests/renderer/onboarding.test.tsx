// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import type { AppShellState, AuthSessionState } from '../../src/shared/types';
import { installNxrpcBridge, makeAppShellState } from './helpers/nxrpcBridge';

const SIGN_IN_BTN_LABEL = 'Sign In via Browser';
const REOPEN_BTN_LABEL = 'Reopen Browser';
const COMPLETING_BTN_LABEL = 'Completing Sign-In…';
const MANUAL_FALLBACK_LABEL =
  "Manual Fallback: Paste Redirect URL (if your browser didn't return automatically)";
const WAITING_BADGE_LABEL = 'Waiting for Browser';
const SIGNING_IN_BADGE_LABEL = 'Signing In…';
const FIXED_PUBLIC_API_TERMS_URL =
  'https://github.com/samuelthomas2774/nxapi-znca-api/blob/docs/docs/public-api-terms.md';

function makeAuthShellState(
  authOverrides: Partial<AuthSessionState> = {},
  shellOverrides: Partial<AppShellState> = {},
): AppShellState {
  return makeAppShellState('idle', {
    onboardingCompleted: false,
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

async function publishAuthShellState(
  publish: (state: AppShellState) => void,
  authOverrides: Partial<AuthSessionState> = {},
  shellOverrides: Partial<AppShellState> = {},
) {
  await act(async () => {
    publish(makeAuthShellState(authOverrides, shellOverrides));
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
        activeFProvider: curr.fProviderCustomUrl ? 'custom' : 'nxapi-znca-api',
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
        activeFProvider: curr.fProviderCustomUrl ? 'custom' : 'nxapi-znca-api',
        watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherTwo' },
        errorMessage: null,
        reauthPrompt: null,
      },
    }),
    signOut: (curr) =>
      makeAuthShellState(
        {},
        {
          onboardingCompleted: curr.onboardingCompleted,
          zncaConsentAccepted: curr.zncaConsentAccepted,
          nxapiAuthClientId: curr.nxapiAuthClientId,
          fProviderCustomUrl: curr.fProviderCustomUrl,
        },
      ),
  });
}

describe('Two-Column Guided Onboarding Wizard & Auth Session via window.nxrpc seam', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders Two-Column Split Rail first-run wizard on macOS and Windows, hides redundant Settings, fixes public-api-terms.md link, and advances Step 1 → Step 2', async () => {
    const user = userEvent.setup();

    for (const [platform, expectedVault] of [
      ['darwin', 'macOS Keychain'],
      ['win32', 'Windows DPAPI'],
    ] as const) {
      cleanup();
      const { api } = installOnboardingBridge(makeAuthShellState({}, { platform }));

      const { container } = render(<App view="full" />);

      // Left rail welcome header, subtitle, progress counter, Privacy & Safety, and disclaimer
      expect(await screen.findByRole('heading', { name: 'Welcome to nxrpc' })).toBeInTheDocument();
      expect(screen.getByText('Guided Setup', { selector: '.fw-subtitle' })).toBeInTheDocument();
      expect(screen.getByTestId('onboarding-progress')).toHaveTextContent(
        '0 of 2 required steps complete',
      );
      expect(screen.getByText(/Primary Nintendo Account untouched:/i)).toBeInTheDocument();
      expect(screen.queryByText(/Main account untouched:/i)).not.toBeInTheDocument();
      expect(screen.getByText(new RegExp(expectedVault))).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /How auth & privacy work ↗/i })).toHaveAttribute(
        'href',
        'https://github.com/JamesDelfini/nxrpc/blob/main/docs/authentication.md',
      );
      expect(
        screen.getByText(/not affiliated with, endorsed by, or sponsored by Nintendo Co\., Ltd\. or Discord Inc\./i),
      ).toBeInTheDocument();

      // Redundant signed-in dashboard panels & Poll Now are hidden during onboarding
      expect(screen.queryByRole('heading', { name: 'Activity & System Settings' })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Live Discord Preview' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Poll Now/i })).not.toBeInTheDocument();

      // Step 1 right pane: disclosure + fixed public-api-terms.md links
      expect(
        screen.getByRole('heading', { name: /Step 1: nxapi-auth API Access/i }),
      ).toBeInTheDocument();
      const privacyNotice = screen.getByTestId('f-provider-privacy-notice');
      expect(privacyNotice).toHaveTextContent(/short-lived JWT/i);
      expect(privacyNotice).toHaveTextContent(/Coral/i);
      expect(privacyNotice).toHaveTextContent(/never.*session_token/i);
      expect(within(privacyNotice).getByRole('link', { name: 'nxapi-znca-api' })).toHaveAttribute(
        'href',
        'https://github.com/samuelthomas2774/nxapi-znca-api',
      );
      expect(
        within(privacyNotice).getByRole('link', { name: 'nxapi-znca-api Public API Terms' }),
      ).toHaveAttribute('href', FIXED_PUBLIC_API_TERMS_URL);

      // Guide box: 6 steps and bottom-aligned link (not in title bar)
      const guideBox = container.querySelector('.guide-box') as HTMLElement;
      expect(guideBox.querySelectorAll('.guide-steps li')).toHaveLength(6);
      expect(guideBox).toHaveTextContent(/ca:gf/);
      expect(guideBox).toHaveTextContent(/ca:er/);
      expect(guideBox).toHaveTextContent(/ca:dr/);
      const guideHead = guideBox.querySelector('.guide-box-head') as HTMLElement;
      const guideActions = guideBox.querySelector('.guide-box-actions') as HTMLElement;
      expect(within(guideHead).queryByRole('link')).not.toBeInTheDocument();
      expect(
        within(guideActions).getByRole('link', {
          name: /Open nxapi-auth\.fancy\.org\.uk\/oauth\/clients ↗/i,
        }),
      ).toHaveAttribute('href', 'https://nxapi-auth.fancy.org.uk/oauth/clients');
      expect(guideBox).toHaveTextContent(/hidden on the main page until you create your first client/i);

      // Save & Continue gated on consent AND non-empty Public Client ID
      const saveBtn = screen.getByRole('button', { name: /Save & Continue/i });
      expect(saveBtn).toBeDisabled();

      await user.click(screen.getByRole('checkbox', { name: /consent/i }));
      expect(api.setZncaConsentAccepted).toHaveBeenCalledWith(true);
      expect(saveBtn).toBeDisabled();

      // Internal whitespace in Client ID keeps Save & Continue disabled with inline hint
      const clientIdInput = screen.getByLabelText(/nxapi-auth Public Client ID/i);
      await user.type(clientIdInput, 'my invalid client id');
      expect(saveBtn).toBeDisabled();
      expect(screen.getByText('Client ID cannot contain spaces.')).toBeInTheDocument();
      expect(api.setNxapiAuthClientId).not.toHaveBeenCalled();

      await user.clear(clientIdInput);
      await user.type(clientIdInput, '  my-public-client-123  ');
      expect(saveBtn).toBeEnabled();
      expect(screen.queryByText('Client ID cannot contain spaces.')).not.toBeInTheDocument();

      await user.click(saveBtn);
      expect(api.setNxapiAuthClientId).toHaveBeenCalledWith('my-public-client-123');

      // Advances to Step 2 and updates progress
      expect(
        await screen.findByRole('heading', { name: /Step 2: Watcher Account Sign-In/i }),
      ).toBeInTheDocument();
      expect(screen.getByTestId('onboarding-progress')).toHaveTextContent(
        '1 of 2 required steps complete',
      );
      const signInBtn = screen.getByRole('button', { name: SIGN_IN_BTN_LABEL });
      expect(signInBtn).toHaveClass('fw-primary-btn');
      expect(signInBtn).toBeEnabled();

      // Security & copy invariants
      expect(container.textContent).not.toContain('NXAPI_AUTH_CLIENT_ID');
      expect(container.textContent).not.toContain('totalPlayTime');
      expect(container.textContent).not.toContain('firstPlayedAt');
    }
  });

  it('supports self-hosted Attestation Provider toggle in Step 1, shows inline URL validation errors, advances on valid save, and clears back to hosted mode', async () => {
    const user = userEvent.setup();
    const { api } = installNxrpcBridge(makeAuthShellState(), {
      setFProviderUrl: (curr, url) => {
        if (url && !url.startsWith('https://')) {
          return {
            ...curr,
            auth: {
              ...curr.auth,
              errorMessage: 'Custom f-Provider URL must use https:// (or http://localhost).',
            },
          };
        }
        return {
          ...curr,
          fProviderCustomUrl: url,
          auth: { ...curr.auth, errorMessage: null },
        };
      },
    });

    render(<App view="full" />);

    await user.click(await screen.findByRole('button', { name: /Using a self-hosted Attestation Provider\?/i }));
    expect(screen.queryByTestId('f-provider-privacy-notice')).not.toBeInTheDocument();
    expect(screen.getByText(/disclosure and/i)).toBeInTheDocument();

    const saveBtn = screen.getByRole('button', { name: /Save & Continue/i });
    expect(saveBtn).toBeDisabled();

    const urlInput = screen.getByLabelText(/Custom f-Provider URL/i);
    await user.type(urlInput, 'http://insecure.example/api/znca');
    expect(saveBtn).toBeEnabled();
    await user.click(saveBtn);

    // Invalid URL keeps user on Step 1 and shows inline error alert
    expect(api.setFProviderUrl).toHaveBeenCalledWith('http://insecure.example/api/znca');
    expect(await screen.findByRole('alert')).toHaveTextContent(/must use https:\/\//i);
    expect(screen.getByRole('heading', { name: /Step 1: nxapi-auth API Access/i })).toBeInTheDocument();

    // Valid URL saves and advances to Step 2 with sign-in enabled
    await user.clear(urlInput);
    await user.type(urlInput, 'https://znca.myserver.test/api/znca/f');
    await user.click(saveBtn);

    expect(api.setFProviderUrl).toHaveBeenCalledWith('https://znca.myserver.test/api/znca/f');
    expect(
      await screen.findByRole('heading', { name: /Step 2: Watcher Account Sign-In/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: SIGN_IN_BTN_LABEL })).toBeEnabled();

    // Navigate back to Step 1: no redundant "Use Default" button, and invalid re-save must stay on Step 1
    await user.click(screen.getByRole('button', { name: /nxapi-auth API/i }));
    expect(screen.getByRole('heading', { name: /Step 1: nxapi-auth API Access/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Use Default$/i })).not.toBeInTheDocument();

    const persistedUrlInput = screen.getByLabelText(/Custom f-Provider URL/i);
    await user.clear(persistedUrlInput);
    await user.type(persistedUrlInput, 'http://still-insecure.example/api/znca');
    await user.click(screen.getByRole('button', { name: /Save & Continue/i }));

    expect(api.setFProviderUrl).toHaveBeenCalledWith('http://still-insecure.example/api/znca');
    expect(await screen.findByRole('alert')).toHaveTextContent(/must use https:\/\//i);
    expect(screen.getByRole('heading', { name: /Step 1: nxapi-auth API Access/i })).toBeInTheDocument();

    // Revert to default hosted nxapi-znca-api via single clear button
    await user.click(screen.getByRole('button', { name: /Use default hosted nxapi-znca-api instead/i }));
    expect(api.setFProviderUrl).toHaveBeenCalledWith(null);
    expect(screen.getByTestId('f-provider-privacy-notice')).toBeInTheDocument();
  });

  it('gates Step 2 sign-in when Step 1 is incomplete, handles Waiting for Browser, Signing In…, validation errors, and Manual Fallback into Step 3', async () => {
    const user = userEvent.setup();
    const { api, publish } = installOnboardingBridge(makeAuthShellState());

    render(<App view="full" />);

    // Clicking Step 2 before Step 1 is complete shows disabled primary button and hint
    await user.click(await screen.findByRole('button', { name: /Watcher Account/i }));
    expect(screen.getByRole('heading', { name: /Step 2: Watcher Account Sign-In/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: SIGN_IN_BTN_LABEL })).toBeDisabled();
    expect(screen.getByTestId('consent-required-hint')).toBeInTheDocument();

    // Publish Step 1 completion -> Sign In via Browser becomes enabled
    await publishAuthShellState(
      publish,
      {},
      { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' },
    );

    const signInBtn = screen.getByRole('button', { name: SIGN_IN_BTN_LABEL });
    expect(signInBtn).toBeEnabled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    // Waiting for Browser state & DOM ordering
    await user.click(signInBtn);
    expect(api.openOAuthSystemBrowser).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText(WAITING_BADGE_LABEL).length).toBeGreaterThanOrEqual(1);

    const reopenBtn = screen.getByRole('button', { name: REOPEN_BTN_LABEL });
    expect(reopenBtn).toHaveClass('fw-primary-btn');
    expect(reopenBtn).toBeEnabled();

    const waitingBanner = screen.getByRole('status');
    expect(waitingBanner).toHaveClass('fw-alert', 'info');
    expect(waitingBanner).toHaveTextContent(
      'Browser opened — sign in with your Watcher Account and click Select this account. nxrpc will finish automatically, or right-click that button, copy the link, and paste it below.',
    );

    const urlInput = screen.getByLabelText(MANUAL_FALLBACK_LABEL);
    expect(reopenBtn.compareDocumentPosition(waitingBanner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(waitingBanner.compareDocumentPosition(urlInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(reopenBtn);
    expect(api.openOAuthSystemBrowser).toHaveBeenCalledTimes(2);

    // Validation error while waiting keeps waiting banner & Reopen Browser
    await publishAuthShellState(
      publish,
      {
        status: 'unauthenticated',
        pendingSystemBrowserUrl: true,
        errorMessage: 'OAuth state mismatch. Please paste the redirect URL from the latest sign-in attempt.',
      },
      { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' },
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/OAuth state mismatch/i);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: REOPEN_BTN_LABEL })).toBeEnabled();

    // Signing In… takes precedence even if pendingSystemBrowserUrl is true
    await publishAuthShellState(
      publish,
      { status: 'signing_in', pendingSystemBrowserUrl: true },
      { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' },
    );
    expect(screen.getAllByText(SIGNING_IN_BADGE_LABEL).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: COMPLETING_BTN_LABEL })).toBeDisabled();

    // Return to waiting and complete via Manual Fallback -> auto-advances to Step 3 (first run)
    await publishAuthShellState(
      publish,
      { status: 'unauthenticated', pendingSystemBrowserUrl: true },
      { zncaConsentAccepted: true, nxapiAuthClientId: 'test-client' },
    );

    await user.type(urlInput, 'npf71b963c1b7b6d119://auth#session_token_code=code-1&state=state-1');
    await user.click(screen.getByRole('button', { name: /Complete Sign-In/i }));
    expect(api.submitOAuthRedirectUrl).toHaveBeenCalledWith(
      'npf71b963c1b7b6d119://auth#session_token_code=code-1&state=state-1',
    );

    // Auto-advanced to Step 3
    expect(
      await screen.findByRole('heading', { name: /Step 3: Custom Discord Display Name/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/✓ Signed in as WatcherTwo/i)).toBeInTheDocument();
    expect(screen.getByTestId('onboarding-progress')).toHaveTextContent(
      '2 of 2 required steps complete',
    );
  });

  it('completes Step 3 via Save & Finish with custom Discord Application ID or via Skip — Use Default (nxrpc)', async () => {
    const user = userEvent.setup();

    // Path A: Save & Finish with Custom Discord Application ID
    const bridgeA = installOnboardingBridge(
      makeAuthShellState(
        {
          status: 'authenticated',
          hasSessionToken: true,
          activeFProvider: 'nxapi-znca-api',
          watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherTwo' },
        },
        {
          onboardingCompleted: false,
          zncaConsentAccepted: true,
          nxapiAuthClientId: 'test-client',
        },
      ),
    );

    const { container } = render(<App view="full" />);
    expect(
      await screen.findByRole('heading', { name: /Step 3: Custom Discord Display Name/i }),
    ).toBeInTheDocument();

    const guideBox = container.querySelector('.guide-box') as HTMLElement;
    expect(guideBox.querySelectorAll('.guide-steps li')).toHaveLength(4);
    expect(guideBox).toHaveTextContent(/No Bot user or bot token is needed/i);
    const guideHead = guideBox.querySelector('.guide-box-head') as HTMLElement;
    const guideActions = guideBox.querySelector('.guide-box-actions') as HTMLElement;
    expect(within(guideHead).queryByRole('link')).not.toBeInTheDocument();
    expect(
      within(guideActions).getByRole('link', { name: /Open Discord Developer Portal ↗/i }),
    ).toHaveAttribute('href', 'https://discord.com/developers/applications');

    const saveFinishBtn = screen.getByRole('button', { name: /Save & Finish/i });
    expect(saveFinishBtn).toBeDisabled();

    await user.type(screen.getByLabelText(/Custom Discord Application ID/i), '987654321098765432');
    expect(saveFinishBtn).toBeEnabled();
    await user.click(saveFinishBtn);

    expect(bridgeA.api.setDiscordClientId).toHaveBeenCalledWith('987654321098765432');
    expect(bridgeA.api.completeOnboarding).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('heading', { name: 'Live Discord Preview' })).toBeInTheDocument();
    expect(screen.queryByTestId('discord-client-id-notice')).not.toBeInTheDocument();

    // Path B: Skip — Use Default (nxrpc)
    cleanup();
    const bridgeB = installOnboardingBridge(
      makeAuthShellState(
        {
          status: 'authenticated',
          hasSessionToken: true,
          activeFProvider: 'nxapi-znca-api',
          watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherTwo' },
        },
        {
          onboardingCompleted: false,
          zncaConsentAccepted: true,
          nxapiAuthClientId: 'test-client',
        },
      ),
    );

    render(<App view="full" />);
    expect(
      await screen.findByRole('heading', { name: /Step 3: Custom Discord Display Name/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Skip — Use Default \(nxrpc\)/i }));

    expect(bridgeB.api.setDiscordClientId).not.toHaveBeenCalled();
    expect(bridgeB.api.completeOnboarding).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('heading', { name: 'Live Discord Preview' })).toBeInTheDocument();
    expect(screen.getByTestId('discord-client-id-notice')).toBeInTheDocument();
  });

  it('starts returning users on Step 2 (Welcome back), surfaces reauth_required, transient_error Retry Sign-In & polling paused note, and disables controls on vault_unavailable', async () => {
    const user = userEvent.setup();
    const { api, publish } = installOnboardingBridge(
      makeAuthShellState(
        {
          status: 'reauth_required',
          reauthPrompt: 'Re-authenticate Watcher Account',
          errorMessage: 'Keychain decryption failed for the stored Auth Session.',
        },
        {
          onboardingCompleted: true,
          zncaConsentAccepted: true,
          nxapiAuthClientId: 'test-client',
        },
      ),
    );

    render(<App view="full" />);

    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(
      screen.getByText('Watcher Account Re-Authentication', { selector: '.fw-subtitle' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Step 2: Watcher Account Sign-In/i })).toBeInTheDocument();

    const reauthAlert = screen.getByText('Re-authenticate Watcher Account');
    expect(reauthAlert).toBeInTheDocument();
    expect(screen.getByText(/Keychain decryption failed/i)).toBeInTheDocument();

    const reauthSignInBtn = screen.getByRole('button', { name: SIGN_IN_BTN_LABEL });
    expect(
      reauthAlert.compareDocumentPosition(reauthSignInBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(reauthSignInBtn);
    expect(api.openOAuthSystemBrowser).toHaveBeenCalledTimes(1);

    // Transient error with paused polling & Retry Sign-In -> straight to dashboard (onboardingCompleted: true)
    await publishAuthShellState(
      publish,
      {
        status: 'transient_error',
        hasSessionToken: true,
        errorMessage: 'All f-token providers failed. Your session_token is preserved — retry later.',
      },
      {
        onboardingCompleted: true,
        zncaConsentAccepted: true,
        nxapiAuthClientId: 'test-client',
        polling: {
          status: 'paused',
          intervalSec: null,
          consecutiveFailures: 1,
          nextPollAtMs: null,
          backoffUntilMs: null,
          errorMessage: 'Paused',
        },
      },
    );

    expect(await screen.findByText(/session_token is preserved/i)).toBeInTheDocument();
    expect(screen.getByText('Polling is paused until authentication recovers.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry Sign-In/i }));
    expect(api.retryAuthSession).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('heading', { name: 'Live Discord Preview' })).toBeInTheDocument();

    // vault_unavailable disables Step 2 sign-in & fallback AND Step 1 consent checkbox
    await publishAuthShellState(
      publish,
      {
        status: 'vault_unavailable',
        errorMessage: 'macOS Keychain encryption is unavailable. Refusing plaintext credential storage.',
      },
      {
        onboardingCompleted: true,
        zncaConsentAccepted: true,
        nxapiAuthClientId: 'test-client',
      },
    );
    expect(await screen.findByText(/Refusing plaintext credential storage/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: SIGN_IN_BTN_LABEL })).toBeDisabled();
    expect(screen.getByLabelText(MANUAL_FALLBACK_LABEL)).toBeDisabled();
    expect(screen.getByRole('button', { name: /Complete Sign-In/i })).toBeDisabled();

    // Navigating to Step 1 while vault_unavailable still shows alert and disables consent checkbox
    await user.click(screen.getByRole('button', { name: /nxapi-auth API/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Refusing plaintext credential storage/i);
    expect(screen.getByRole('checkbox', { name: /consent/i })).toBeDisabled();
  });

  it('returns to Step 2 on Sign Out for returning users and preserves Popover re-auth button', async () => {
    const user = userEvent.setup();
    const { api } = installOnboardingBridge(
      makeAuthShellState(
        {
          status: 'authenticated',
          hasSessionToken: true,
          activeFProvider: 'nxapi-znca-api',
          watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherTwo' },
        },
        {
          onboardingCompleted: true,
          zncaConsentAccepted: true,
          nxapiAuthClientId: 'saved-client-id',
        },
      ),
    );

    render(<App view="full" />);

    expect(await screen.findByText(/WatcherTwo/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Sign Out/i }));
    expect(api.signOut).toHaveBeenCalledTimes(1);

    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Step 2: Watcher Account Sign-In/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: SIGN_IN_BTN_LABEL })).toBeEnabled();

    cleanup();
    const reauthBridge = installOnboardingBridge(
      makeAuthShellState(
        {
          status: 'reauth_required',
          reauthPrompt: 'Re-authenticate Watcher Account',
        },
        { onboardingCompleted: true },
      ),
    );
    render(<App view="popover" />);
    const promptBtn = await screen.findByRole('button', { name: /Re-authenticate Watcher Account/i });
    await user.click(promptBtn);
    expect(reauthBridge.api.openFullWindow).toHaveBeenCalledTimes(1);
  });

  it('does not snap back to Step 3 when Step 1 state changes while already authenticated, and keeps Step 1 button labeled Save & Continue', async () => {
    const user = userEvent.setup();
    installOnboardingBridge(
      makeAuthShellState(
        {
          status: 'authenticated',
          hasSessionToken: true,
          activeFProvider: 'nxapi-znca-api',
          watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherTwo' },
        },
        {
          onboardingCompleted: false,
          zncaConsentAccepted: true,
          nxapiAuthClientId: 'test-client',
        },
      ),
    );

    render(<App view="full" />);
    expect(
      await screen.findByRole('heading', { name: /Step 3: Custom Discord Display Name/i }),
    ).toBeInTheDocument();

    // Navigate back to Step 1 while already authenticated
    await user.click(screen.getByRole('button', { name: /nxapi-auth API/i }));
    expect(screen.getByRole('heading', { name: /Step 1: nxapi-auth API Access/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Save & Continue$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Update & Continue/i })).not.toBeInTheDocument();

    // Toggling consent changes step1Complete while already authenticated -> must NOT snap back to Step 3
    const consentCheckbox = screen.getByRole('checkbox', { name: /consent/i });
    await user.click(consentCheckbox);
    expect(screen.getByRole('heading', { name: /Step 1: nxapi-auth API Access/i })).toBeInTheDocument();

    await user.click(consentCheckbox);
    expect(screen.getByRole('heading', { name: /Step 1: nxapi-auth API Access/i })).toBeInTheDocument();
  });
});
