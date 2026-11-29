import { useState, type FormEvent } from 'react';
import type { AuthSessionState } from '../../shared/types';

interface WatcherOnboardingPanelProps {
  auth: AuthSessionState;
  pollingPaused?: boolean;
  onStartOAuthWindow: () => void;
  onOpenOAuthSystemBrowser: () => void;
  onSubmitOAuthRedirectUrl: (url: string) => void;
  onRetryAuthSession: () => void;
}

export function WatcherOnboardingPanel({
  auth,
  pollingPaused = false,
  onStartOAuthWindow,
  onOpenOAuthSystemBrowser,
  onSubmitOAuthRedirectUrl,
  onRetryAuthSession,
}: WatcherOnboardingPanelProps) {
  const [pastedUrl, setPastedUrl] = useState('');
  const isSigningIn = auth.status === 'signing_in';
  const isVaultUnavailable = auth.status === 'vault_unavailable';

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
        <span className="state-badge">{isSigningIn ? 'Signing In…' : 'Setup Required'}</span>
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
        <strong>f-Token Attestation Privacy</strong>
        <p>
          Client attestation defaults to <code>imink</code> with automatic fallback to{' '}
          <code>nxapi-znca-api</code> (or your self-hosted URL below). Only short-lived JWTs (
          <code>id_token</code>), timestamps, and request IDs are sent to the <code>f</code>{' '}
          provider — never your <code>session_token</code>.
        </p>
      </div>

      <div className="fw-auth-actions">
        <button
          type="button"
          className="fw-primary-btn"
          disabled={isSigningIn || isVaultUnavailable}
          onClick={onStartOAuthWindow}
        >
          {isSigningIn ? 'Waiting for Nintendo Sign-In…' : 'Sign In with Watcher Account'}
        </button>
        <button
          type="button"
          className="footer-btn"
          disabled={isVaultUnavailable}
          onClick={onOpenOAuthSystemBrowser}
        >
          Open in System Browser
        </button>
      </div>

      <form className="fw-fallback-form" onSubmit={handleSubmit}>
        <label htmlFor="oauth-redirect-url" className="fw-field-label">
          Paste Redirect URL (for passkeys, 2FA, or external password managers)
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
