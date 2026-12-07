import { useState, type FormEvent } from 'react';
import type { AuthSessionState } from '../../shared/types';
import { OptionalSettingForm } from './OptionalSettingForm';

type OnboardingPhase = 'signing_in' | 'waiting' | 'setup';

const ONBOARDING_PHASE_COPY: Record<
  OnboardingPhase,
  { badgeLabel: string; primaryButtonLabel: string }
> = {
  signing_in: {
    badgeLabel: 'Signing In…',
    primaryButtonLabel: 'Completing Sign-In…',
  },
  waiting: {
    badgeLabel: 'Waiting for Browser',
    primaryButtonLabel: 'Reopen Browser (Watcher Account) ↗',
  },
  setup: {
    badgeLabel: 'Setup Required',
    primaryButtonLabel: 'Sign In with Browser (Watcher Account) ↗',
  },
};

interface WatcherOnboardingPanelProps {
  auth: AuthSessionState;
  pollingPaused?: boolean;
  fProviderCustomUrl: string | null;
  nxapiAuthClientId: string | null;
  zncaConsentAccepted: boolean;
  onOpenOAuthSystemBrowser: () => void;
  onSubmitOAuthRedirectUrl: (url: string) => void;
  onRetryAuthSession: () => void;
  onSetNxapiAuthClientId: (clientId: string | null) => void;
  onSetZncaConsentAccepted: (accepted: boolean) => void;
}

export function WatcherOnboardingPanel({
  auth,
  pollingPaused = false,
  fProviderCustomUrl,
  nxapiAuthClientId,
  zncaConsentAccepted,
  onOpenOAuthSystemBrowser,
  onSubmitOAuthRedirectUrl,
  onRetryAuthSession,
  onSetNxapiAuthClientId,
  onSetZncaConsentAccepted,
}: WatcherOnboardingPanelProps) {
  const [pastedUrl, setPastedUrl] = useState('');
  const phase: OnboardingPhase =
    auth.status === 'signing_in'
      ? 'signing_in'
      : auth.pendingSystemBrowserUrl
        ? 'waiting'
        : 'setup';
  const { badgeLabel, primaryButtonLabel } = ONBOARDING_PHASE_COPY[phase];
  const isVaultUnavailable = auth.status === 'vault_unavailable';
  const requiresHostedConsent = fProviderCustomUrl === null;
  const isConsentBlocked = requiresHostedConsent && !zncaConsentAccepted;
  const disableSignInActions = isVaultUnavailable || isConsentBlocked;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (pastedUrl.trim().length > 0) {
      onSubmitOAuthRedirectUrl(pastedUrl);
    }
  };

  return (
    <section className="fw-panel fw-onboarding-panel">
      <div className="fw-panel-head">
        <h2>Watcher Account Setup</h2>
        <span className="state-badge">{badgeLabel}</span>
      </div>

      {auth.reauthPrompt || auth.errorMessage ? (
        <div className={`fw-alert ${auth.status === 'transient_error' ? 'warning' : 'error'}`} role="alert">
          {auth.reauthPrompt ? <div className="fw-alert-title">{auth.reauthPrompt}</div> : null}
          {auth.errorMessage ? <div className="fw-alert-body">{auth.errorMessage}</div> : null}
          {auth.status === 'transient_error' && pollingPaused ? (
            <div className="fw-alert-body">Polling is paused until authentication recovers.</div>
          ) : null}
          {auth.status === 'transient_error' && auth.hasSessionToken ? (
            <button type="button" className="footer-btn" onClick={onRetryAuthSession}>
              Retry Sign-In
            </button>
          ) : null}
        </div>
      ) : null}

      <ol className="fw-checklist">
        <li>
          Create a free secondary Watcher Account on Nintendo (never sign in with your primary Nintendo Account).
        </li>
        <li>
          Link it once to a Switch profile so Nintendo enables friend-list presence visibility.
        </li>
        <li>
          Add your Target Profile as a friend on the Watcher Account.
        </li>
      </ol>

      <div className="fw-privacy-notice" data-testid="f-provider-privacy-notice">
        <strong>nxapi-znca-api Attestation &amp; Encryption Disclosure</strong>
        <p>
          Unless you configure a self-hosted server below, Coral v4 authentication and Presence
          sync use{' '}
          <a
            href="https://github.com/samuelthomas2774/nxapi-znca-api/blob/main/docs/public-api-terms.md"
            target="_blank"
            rel="noreferrer"
          >
            nxapi-znca-api
          </a>{' '}
          (with free <code>client_credentials</code> authorization via{' '}
          <a href="https://nxapi-auth.fancy.org.uk/" target="_blank" rel="noreferrer">
            nxapi-auth
          </a>
          ). Short-lived JWTs (<code>id_token</code>), Coral access tokens, and Coral request /
          response payloads pass through that service for Nintendo request signing and binary
          encryption — <strong>never</strong> your long-lived Nintendo <code>session_token</code>.
        </p>

        {requiresHostedConsent ? (
          <label className="fw-consent-label" htmlFor="znca-consent-checkbox">
            <input
              id="znca-consent-checkbox"
              type="checkbox"
              checked={zncaConsentAccepted}
              disabled={isVaultUnavailable}
              onChange={(event) => onSetZncaConsentAccepted(event.target.checked)}
            />
            <span>
              I have reviewed the{' '}
              <a
                href="https://github.com/samuelthomas2774/nxapi-znca-api/blob/main/docs/public-api-terms.md"
                target="_blank"
                rel="noreferrer"
              >
                nxapi-znca-api Public API Terms
              </a>{' '}
              and consent to sending my short-lived JWTs, Coral token, and Coral payloads to{' '}
              <code>nxapi-znca-api</code>.
            </span>
          </label>
        ) : (
          <div className="fw-field-hint">
            Custom attestation server active ({fProviderCustomUrl}). Hosted disclosure waived.
          </div>
        )}
      </div>

      {requiresHostedConsent && !nxapiAuthClientId ? (
        <div className="fw-setup-subcard">
          <OptionalSettingForm
            inputId="onboarding-nxapi-auth-client-id"
            label="nxapi-auth Public Client ID (free at nxapi-auth.fancy.org.uk)"
            inputType="text"
            placeholder="Paste your Public Client ID"
            submitLabel="Save nxapi-auth ID"
            clearLabel="Clear"
            value={nxapiAuthClientId}
            activeHint={(val) => `Using nxapi-auth Public Client ID: ${val}`}
            defaultHint="Create an OAuth client (type: Public) at nxapi-auth.fancy.org.uk and paste its Client ID here before signing in."
            onSave={onSetNxapiAuthClientId}
          />
        </div>
      ) : null}

      <div className="fw-auth-actions">
        <button
          type="button"
          className="fw-primary-btn"
          disabled={phase === 'signing_in' || disableSignInActions}
          onClick={onOpenOAuthSystemBrowser}
        >
          {primaryButtonLabel}
        </button>
      </div>
      {isConsentBlocked ? (
        <div className="fw-field-hint" data-testid="consent-required-hint">
          Accept the nxapi-znca-api disclosure above (or configure a custom self-hosted URL below) to
          enable sign-in.
        </div>
      ) : null}
      {phase === 'waiting' ? (
        <div className="fw-alert info" role="status">
          Browser opened — sign in with your Watcher Account and click{' '}
          <strong>Select this account</strong>. nxrpc will finish automatically, or right-click that
          button, copy the link, and paste it below.
        </div>
      ) : null}

      <form className="fw-fallback-form" onSubmit={handleSubmit}>
        <label htmlFor="oauth-redirect-url" className="fw-field-label">
          Manual Fallback: Paste Redirect URL (if your browser didn&apos;t return automatically)
        </label>
        <div className="fw-input-row">
          <input
            id="oauth-redirect-url"
            type="text"
            className="fw-input"
            value={pastedUrl}
            onChange={(event) => setPastedUrl(event.target.value)}
            placeholder="npf71b963c1b7b6d119://auth#session_token_code=..."
            disabled={isVaultUnavailable}
          />
          <button
            type="submit"
            className="footer-btn"
            disabled={isVaultUnavailable || pastedUrl.trim().length === 0}
          >
            Complete Sign-In
          </button>
        </div>
      </form>
    </section>
  );
}
