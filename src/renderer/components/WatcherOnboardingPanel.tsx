import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AppPlatform, AuthSessionState } from '../../shared/types';
import {
  AUTH_DOCS_URL,
  DiscordAppGuideBox,
  NXAPI_AUTH_URL,
  NXAPI_PUBLIC_API_TERMS_URL,
  NxapiAuthGuideBox,
  UnofficialDisclaimerFooter,
} from './SetupGuides';

type OnboardingStep = 1 | 2 | 3;
type OnboardingPhase = 'signing_in' | 'waiting' | 'setup';

interface StepDefinition {
  num: OnboardingStep;
  short: string;
  title: string;
  subtitle: string;
}

const STEP_DEFINITIONS: readonly StepDefinition[] = [
  {
    num: 1,
    short: 'nxapi-auth API',
    title: 'nxapi-auth API Access',
    subtitle:
      "Nintendo's Switch Online API requires signed requests. nxapi-auth gives nxrpc free OAuth access without needing an Android emulator.",
  },
  {
    num: 2,
    short: 'Watcher Account',
    title: 'Watcher Account Sign-In',
    subtitle:
      'nxrpc observes your Target Profile as a friend via a free secondary Watcher Account, so your main Nintendo credentials never touch this app.',
  },
  {
    num: 3,
    short: 'Discord Name',
    title: 'Custom Discord Display Name',
    subtitle:
      'Discord locks the activity header to the Discord Application name. Keep built-in "nxrpc", or use your own app name like "Nintendo Switch 2".',
  },
];

const STEP_BY_NUM: Record<OnboardingStep, StepDefinition> = {
  1: STEP_DEFINITIONS[0]!,
  2: STEP_DEFINITIONS[1]!,
  3: STEP_DEFINITIONS[2]!,
};

const PHASE_COPY: Record<OnboardingPhase, { badgeLabel: string; primaryButtonLabel: string }> = {
  signing_in: {
    badgeLabel: 'Signing In…',
    primaryButtonLabel: 'Completing Sign-In…',
  },
  waiting: {
    badgeLabel: 'Waiting for Browser',
    primaryButtonLabel: 'Reopen Browser',
  },
  setup: {
    badgeLabel: 'Required',
    primaryButtonLabel: 'Sign In via Browser',
  },
};

export interface WatcherOnboardingPanelProps {
  platform: AppPlatform;
  auth: AuthSessionState;
  pollingPaused?: boolean;
  onboardingCompleted: boolean;
  fProviderCustomUrl: string | null;
  nxapiAuthClientId: string | null;
  zncaConsentAccepted: boolean;
  discordClientId: string | null;
  onOpenOAuthSystemBrowser: () => void;
  onSubmitOAuthRedirectUrl: (url: string) => void;
  onRetryAuthSession: () => void;
  onSetFProviderUrl: (url: string | null) => void;
  onSetNxapiAuthClientId: (clientId: string | null) => void;
  onSetZncaConsentAccepted: (accepted: boolean) => void;
  onSetDiscordClientId: (clientId: string | null) => void | Promise<void>;
  onCompleteOnboarding: () => void;
}

interface AuthAlertBannerProps {
  auth: AuthSessionState;
  pollingPaused: boolean;
  onRetryAuthSession: () => void;
}

function AuthAlertBanner({ auth, pollingPaused, onRetryAuthSession }: AuthAlertBannerProps) {
  if (!auth.reauthPrompt && !auth.errorMessage) return null;
  return (
    <div
      className={`fw-alert ${auth.status === 'transient_error' ? 'warning' : 'error'}`}
      role="alert"
    >
      {auth.reauthPrompt ? <div className="fw-alert-title">{auth.reauthPrompt}</div> : null}
      {auth.errorMessage ? <div className="fw-alert-body">{auth.errorMessage}</div> : null}
      {auth.status === 'transient_error' && pollingPaused ? (
        <div className="fw-alert-body">Polling is paused until authentication recovers.</div>
      ) : null}
      {auth.status === 'transient_error' && auth.hasSessionToken ? (
        <div>
          <button type="button" className="footer-btn" onClick={onRetryAuthSession}>
            Retry Sign-In
          </button>
        </div>
      ) : null}
    </div>
  );
}

interface Step1ApiAccessProps {
  auth: AuthSessionState;
  isVaultUnavailable: boolean;
  step1Complete: boolean;
  useSelfHosted: boolean;
  fProviderCustomUrl: string | null;
  nxapiAuthClientId: string | null;
  zncaConsentAccepted: boolean;
  nxapiDraft: string;
  fUrlDraft: string;
  onNxapiDraftChange: (value: string) => void;
  onFUrlDraftChange: (value: string) => void;
  onToggleSelfHosted: (nextSelfHosted: boolean) => void;
  onSetZncaConsentAccepted: (accepted: boolean) => void;
  onSaveHosted: (event: FormEvent) => void;
  onSaveSelfHosted: (event: FormEvent) => void;
  onRevertToHosted: () => void;
}

function Step1ApiAccess({
  auth,
  isVaultUnavailable,
  step1Complete,
  useSelfHosted,
  fProviderCustomUrl,
  nxapiAuthClientId,
  zncaConsentAccepted,
  nxapiDraft,
  fUrlDraft,
  onNxapiDraftChange,
  onFUrlDraftChange,
  onToggleSelfHosted,
  onSetZncaConsentAccepted,
  onSaveHosted,
  onSaveSelfHosted,
  onRevertToHosted,
}: Step1ApiAccessProps) {
  const canSaveHosted =
    !isVaultUnavailable && zncaConsentAccepted && nxapiDraft.trim().length > 0;
  const canSaveSelfHosted = !isVaultUnavailable && fUrlDraft.trim().length > 0;

  return (
    <div className="step-stack">
      {(isVaultUnavailable || useSelfHosted) && auth.errorMessage ? (
        <div className="fw-alert error" role="alert">
          {auth.reauthPrompt ? <div className="fw-alert-title">{auth.reauthPrompt}</div> : null}
          <div className="fw-alert-body">{auth.errorMessage}</div>
        </div>
      ) : null}

      {useSelfHosted ? (
        <>
          <div className="fw-alert info">
            <div className="fw-alert-title">Self-Hosted Attestation Provider</div>
            <div>
              Hosted <code>nxapi-znca-api</code> disclosure and <code>nxapi-auth</code> Client ID
              are waived while a custom provider URL is configured.
            </div>
          </div>

          <form className="step-stack" onSubmit={onSaveSelfHosted}>
            <div>
              <label className="fw-field-label" htmlFor="step1-custom-provider-input">
                Custom f-Provider URL
              </label>
              <div className="fw-input-row">
                <input
                  id="step1-custom-provider-input"
                  className="fw-input"
                  type="url"
                  placeholder="https://your-znca-server.example/api/znca"
                  value={fUrlDraft}
                  disabled={isVaultUnavailable}
                  onChange={(event) => onFUrlDraftChange(event.target.value)}
                />
                <button
                  type="submit"
                  className="fw-primary-btn"
                  disabled={!canSaveSelfHosted}
                >
                  Save &amp; Continue
                </button>
                {fProviderCustomUrl ? (
                  <button
                    type="button"
                    className="footer-btn"
                    disabled={isVaultUnavailable}
                    onClick={onRevertToHosted}
                  >
                    Use Default
                  </button>
                ) : null}
              </div>
            </div>
          </form>

          <div>
            <button type="button" className="fw-ghost-link" onClick={onRevertToHosted}>
              ← Use default hosted nxapi-znca-api instead
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="fw-privacy-notice" data-testid="f-provider-privacy-notice">
            <strong>nxapi-znca-api Attestation &amp; Encryption Disclosure</strong>
            <p>
              Nintendo Switch Online (Coral v4) signing and binary encryption use hosted{' '}
              <a href={NXAPI_PUBLIC_API_TERMS_URL} target="_blank" rel="noreferrer">
                nxapi-znca-api
              </a>{' '}
              with free OAuth 2.0 authorization via{' '}
              <a href={NXAPI_AUTH_URL} target="_blank" rel="noreferrer">
                nxapi-auth
              </a>
              . Short-lived JWTs (<code>id_token</code>), Coral access tokens, and Coral request /
              response payloads pass through that service — <strong>never</strong> your long-lived
              Nintendo <code>session_token</code>.
            </p>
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
                <a href={NXAPI_PUBLIC_API_TERMS_URL} target="_blank" rel="noreferrer">
                  nxapi-znca-api Public API Terms
                </a>{' '}
                and consent to using hosted <code>nxapi-znca-api</code>.
              </span>
            </label>
          </div>

          <NxapiAuthGuideBox />

          <form onSubmit={onSaveHosted}>
            <label className="fw-field-label" htmlFor="step1-nxapi-input">
              nxapi-auth Public Client ID
            </label>
            <div className="fw-input-row">
              <input
                id="step1-nxapi-input"
                className="fw-input"
                type="text"
                placeholder="Paste your Public Client ID from nxapi-auth.fancy.org.uk"
                value={nxapiDraft}
                disabled={isVaultUnavailable}
                onChange={(event) => onNxapiDraftChange(event.target.value)}
              />
              <button type="submit" className="fw-primary-btn" disabled={!canSaveHosted}>
                {step1Complete && nxapiAuthClientId ? 'Update & Continue' : 'Save & Continue'}
              </button>
            </div>
            <div className="fw-field-hint">
              {!zncaConsentAccepted
                ? 'Accept the nxapi-znca-api disclosure above to continue.'
                : 'Saved locally in settings.json. Never shared with third parties.'}
            </div>
          </form>

          <div className="step-actions">
            <button
              type="button"
              className="fw-ghost-link"
              onClick={() => onToggleSelfHosted(true)}
            >
              Using a self-hosted Attestation Provider?
            </button>
          </div>
        </>
      )}
    </div>
  );
}

interface Step2WatcherSignInProps {
  auth: AuthSessionState;
  phase: OnboardingPhase;
  pollingPaused: boolean;
  isVaultUnavailable: boolean;
  step1Complete: boolean;
  pastedUrl: string;
  onPastedUrlChange: (value: string) => void;
  onOpenOAuthSystemBrowser: () => void;
  onSubmitManualRedirect: (event: FormEvent) => void;
  onRetryAuthSession: () => void;
}

function Step2WatcherSignIn({
  auth,
  phase,
  pollingPaused,
  isVaultUnavailable,
  step1Complete,
  pastedUrl,
  onPastedUrlChange,
  onOpenOAuthSystemBrowser,
  onSubmitManualRedirect,
  onRetryAuthSession,
}: Step2WatcherSignInProps) {
  const { primaryButtonLabel } = PHASE_COPY[phase];
  const disablePrimary = phase === 'signing_in' || isVaultUnavailable || !step1Complete;

  return (
    <div className="step-stack">
      <AuthAlertBanner
        auth={auth}
        pollingPaused={pollingPaused}
        onRetryAuthSession={onRetryAuthSession}
      />

      <div className="guide-box">
        <div className="guide-box-head">
          <span className="guide-box-title">One-time Watcher Account preparation</span>
          <span className="state-badge">No NSO subscription needed</span>
        </div>
        <ol className="guide-steps">
          <li>
            Create a free secondary Nintendo Account (<strong>Watcher Account</strong>) — never sign
            in with your main Nintendo Account.
          </li>
          <li>
            On your Switch or Switch 2, add a second local user and link it once to your{' '}
            <strong>Watcher Account</strong>.
          </li>
          <li>
            Friend your <strong>Target Profile</strong> from the <strong>Watcher Account</strong>{' '}
            and set online visibility to <strong>All Friends</strong> (or{' '}
            <strong>Best Friends</strong>).
          </li>
          <li>
            Click <strong>Sign In via Browser</strong> below, sign in as your{' '}
            <strong>Watcher Account</strong>, and click <strong>Select this account</strong>.
          </li>
        </ol>
      </div>

      <div className="step-actions">
        <button
          type="button"
          className="fw-primary-btn"
          disabled={disablePrimary}
          onClick={onOpenOAuthSystemBrowser}
        >
          {primaryButtonLabel}
        </button>
      </div>

      {!step1Complete ? (
        <div className="fw-field-hint" data-testid="consent-required-hint">
          Complete Step 1 (nxapi-auth Public Client ID &amp; consent, or self-hosted Attestation
          Provider) to enable sign-in.
        </div>
      ) : null}

      {phase === 'waiting' ? (
        <div className="fw-alert info" role="status">
          Browser opened — sign in with your <strong>Watcher Account</strong> and click{' '}
          <strong>Select this account</strong>. nxrpc will finish automatically, or right-click that
          button, copy the link, and paste it below.
        </div>
      ) : null}

      <form className="fw-fallback-form" onSubmit={onSubmitManualRedirect}>
        <label htmlFor="oauth-redirect-url" className="fw-field-label">
          Manual Fallback: Paste Redirect URL (if your browser didn&apos;t return automatically)
        </label>
        <div className="fw-input-row">
          <input
            id="oauth-redirect-url"
            type="text"
            className="fw-input"
            value={pastedUrl}
            onChange={(event) => onPastedUrlChange(event.target.value)}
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
    </div>
  );
}

interface Step3DiscordNameProps {
  auth: AuthSessionState;
  isVaultUnavailable: boolean;
  discordDraft: string;
  onDiscordDraftChange: (value: string) => void;
  onSaveAndFinish: (event: FormEvent) => void;
  onSkip: () => void;
}

function Step3DiscordName({
  auth,
  isVaultUnavailable,
  discordDraft,
  onDiscordDraftChange,
  onSaveAndFinish,
  onSkip,
}: Step3DiscordNameProps) {
  const isAuthenticated = auth.status === 'authenticated';

  return (
    <div className="step-stack">
      {isVaultUnavailable && auth.errorMessage ? (
        <div className="fw-alert error" role="alert">
          <div className="fw-alert-body">{auth.errorMessage}</div>
        </div>
      ) : null}

      {isAuthenticated ? (
        <div className="fw-alert success">
          <div className="fw-alert-title">
            ✓ Signed in as {auth.watcherAccount?.displayName ?? 'Watcher Account'}
          </div>
          <div>
            Your Watcher Account is connected! Discord Rich Presence already works out of the box
            showing <strong>nxrpc</strong>.
          </div>
        </div>
      ) : (
        <div className="fw-alert info">
          <div className="fw-alert-title">Optional customization</div>
          <div>
            Discord Rich Presence works immediately as <strong>nxrpc</strong> once Step 2 is
            complete. Only fill this in if you want a custom title like{' '}
            <strong>Nintendo Switch 2</strong>.
          </div>
        </div>
      )}

      <DiscordAppGuideBox />

      <form onSubmit={onSaveAndFinish}>
        <label className="fw-field-label" htmlFor="step3-discord-input">
          Custom Discord Application ID (optional)
        </label>
        <div className="fw-input-row">
          <input
            id="step3-discord-input"
            className="fw-input"
            type="text"
            inputMode="numeric"
            placeholder="Paste Discord Application ID (e.g. named Nintendo Switch 2)"
            value={discordDraft}
            onChange={(event) => onDiscordDraftChange(event.target.value)}
          />
          <button
            type="submit"
            className="fw-primary-btn"
            disabled={discordDraft.trim().length === 0}
          >
            Save &amp; Finish
          </button>
        </div>
        <div className="fw-field-hint">
          Leave blank to keep the built-in <strong>nxrpc</strong> Discord app. You can change or
          reset this anytime in Settings.
        </div>
      </form>

      <div className="step-actions">
        <button type="button" className="footer-btn" onClick={onSkip}>
          Skip — Use Default (nxrpc)
        </button>
      </div>
    </div>
  );
}

/** Two-Column Split Rail guided 3-step onboarding wizard. */
export function WatcherOnboardingPanel({
  platform,
  auth,
  pollingPaused = false,
  onboardingCompleted,
  fProviderCustomUrl,
  nxapiAuthClientId,
  zncaConsentAccepted,
  discordClientId,
  onOpenOAuthSystemBrowser,
  onSubmitOAuthRedirectUrl,
  onRetryAuthSession,
  onSetFProviderUrl,
  onSetNxapiAuthClientId,
  onSetZncaConsentAccepted,
  onSetDiscordClientId,
  onCompleteOnboarding,
}: WatcherOnboardingPanelProps) {
  const step1Complete =
    fProviderCustomUrl !== null || (zncaConsentAccepted && Boolean(nxapiAuthClientId));
  const step2Complete = auth.status === 'authenticated';
  const step3Complete = onboardingCompleted;
  const requiredDone = (step1Complete ? 1 : 0) + (step2Complete ? 1 : 0);
  const isVaultUnavailable = auth.status === 'vault_unavailable';
  const phase: OnboardingPhase =
    auth.status === 'signing_in'
      ? 'signing_in'
      : auth.pendingSystemBrowserUrl
        ? 'waiting'
        : 'setup';

  const [activeStep, setActiveStep] = useState<OnboardingStep>(() => {
    if (auth.status === 'authenticated' && !onboardingCompleted) return 3;
    return step1Complete ? 2 : 1;
  });
  const [useSelfHosted, setUseSelfHosted] = useState(() => fProviderCustomUrl !== null);
  const [nxapiDraft, setNxapiDraft] = useState(() => nxapiAuthClientId ?? '');
  const [fUrlDraft, setFUrlDraft] = useState(() => fProviderCustomUrl ?? '');
  const [discordDraft, setDiscordDraft] = useState(() => discordClientId ?? '');
  const [pastedUrl, setPastedUrl] = useState('');

  const prevAuthStatusRef = useRef(auth.status);
  const pendingSelfHostedAdvanceRef = useRef(false);

  useEffect(() => {
    setNxapiDraft(nxapiAuthClientId ?? '');
  }, [nxapiAuthClientId]);

  useEffect(() => {
    setFUrlDraft(fProviderCustomUrl ?? '');
    if (fProviderCustomUrl !== null) {
      setUseSelfHosted(true);
    }
  }, [fProviderCustomUrl]);

  useEffect(() => {
    setDiscordDraft(discordClientId ?? '');
  }, [discordClientId]);

  useEffect(() => {
    if (!pendingSelfHostedAdvanceRef.current) return;
    if (fProviderCustomUrl !== null) {
      pendingSelfHostedAdvanceRef.current = false;
      setActiveStep(2);
    } else if (auth.errorMessage) {
      pendingSelfHostedAdvanceRef.current = false;
    }
  }, [fProviderCustomUrl, auth.errorMessage]);

  useEffect(() => {
    if (auth.status === 'authenticated' && !onboardingCompleted) {
      setActiveStep(3);
    } else if (
      prevAuthStatusRef.current !== auth.status &&
      (auth.status === 'reauth_required' ||
        auth.status === 'transient_error' ||
        auth.status === 'vault_unavailable') &&
      step1Complete
    ) {
      setActiveStep(2);
    }
    prevAuthStatusRef.current = auth.status;
  }, [auth.status, onboardingCompleted, step1Complete]);

  const stepStatus: Record<OnboardingStep, { done: boolean; badge: string; badgeClass: string }> = {
    1: {
      done: step1Complete,
      badge: step1Complete ? 'Done ✓' : 'Required',
      badgeClass: step1Complete ? 'live' : 'accent',
    },
    2: {
      done: step2Complete,
      badge: step2Complete ? 'Connected ✓' : PHASE_COPY[phase].badgeLabel,
      badgeClass: step2Complete ? 'live' : phase === 'waiting' ? 'warning' : 'accent',
    },
    3: {
      done: step3Complete,
      badge: step3Complete ? 'Done ✓' : 'Optional',
      badgeClass: step3Complete ? 'live' : '',
    },
  };

  const currentDef = STEP_BY_NUM[activeStep];
  const currentStatus = stepStatus[activeStep];
  const vaultLabel = platform === 'win32' ? 'Windows DPAPI' : 'macOS Keychain';

  const handleSaveHosted = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = nxapiDraft.trim();
    if (!zncaConsentAccepted || trimmed.length === 0 || isVaultUnavailable) return;
    onSetNxapiAuthClientId(trimmed);
    setActiveStep(2);
  };

  const handleSaveSelfHosted = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = fUrlDraft.trim();
    if (trimmed.length === 0 || isVaultUnavailable) return;
    if (trimmed === fProviderCustomUrl) {
      setActiveStep(2);
      return;
    }
    pendingSelfHostedAdvanceRef.current = true;
    onSetFProviderUrl(trimmed);
  };

  const handleRevertToHosted = () => {
    pendingSelfHostedAdvanceRef.current = false;
    if (fProviderCustomUrl !== null) {
      onSetFProviderUrl(null);
    }
    setFUrlDraft('');
    setUseSelfHosted(false);
  };

  const handleManualRedirectSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (pastedUrl.trim().length > 0 && !isVaultUnavailable) {
      onSubmitOAuthRedirectUrl(pastedUrl);
    }
  };

  const handleSaveDiscordAndFinish = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = discordDraft.trim();
    if (trimmed.length === 0) return;
    void Promise.resolve(onSetDiscordClientId(trimmed)).then(() => {
      if (step2Complete) {
        onCompleteOnboarding();
      } else {
        setActiveStep(2);
      }
    });
  };

  const handleSkipStep3 = () => {
    if (step2Complete) {
      onCompleteOnboarding();
    } else {
      setActiveStep(2);
    }
  };

  return (
    <>
      <aside className="split-rail">
        <div className="split-welcome">
          <h2 className="split-welcome-title">
            {onboardingCompleted ? 'Welcome back' : 'Welcome to nxrpc'}
          </h2>
          <p className="split-welcome-desc">
            {onboardingCompleted
              ? 'Your API setup is saved. Sign back in with your Watcher Account to resume live Discord presence.'
              : 'Mirror your Switch & Switch 2 games to Discord in a few minutes — without touching your main Nintendo Account.'}
          </p>
          <div className="split-progress-meta" data-testid="onboarding-progress">
            {requiredDone} of 2 required steps complete
          </div>
        </div>

        <nav className="split-steps-group" aria-label="Guided Setup">
          <div className="split-rail-heading">Guided Setup</div>
          {STEP_DEFINITIONS.map((step) => {
            const status = stepStatus[step.num];
            const isActive = activeStep === step.num;
            const numClass = status.done ? 'done' : isActive ? 'active' : '';
            return (
              <button
                key={step.num}
                type="button"
                className={`rail-item ${isActive ? 'active' : ''}`}
                aria-current={isActive ? 'step' : undefined}
                onClick={() => setActiveStep(step.num)}
              >
                <span className={`step-num ${numClass}`}>{status.done ? '✓' : step.num}</span>
                <div>
                  <div className="rail-item-title">{step.short}</div>
                  <div className="rail-item-sub">{status.badge}</div>
                </div>
              </button>
            );
          })}
        </nav>

        <div className="split-facts">
          <div className="split-facts-title">Privacy &amp; Safety</div>
          <ul className="split-facts-list">
            <li>
              <strong>Main account untouched:</strong> observes via a free secondary Watcher
              Account.
            </li>
            <li>
              <strong>Encrypted locally:</strong> tokens protected with {vaultLabel}.
            </li>
            <li>
              <strong>Playtime hidden:</strong> lifetime hours are always stripped.
            </li>
          </ul>
          <a className="split-facts-link" href={AUTH_DOCS_URL} target="_blank" rel="noreferrer">
            How auth &amp; privacy work ↗
          </a>
        </div>

        <UnofficialDisclaimerFooter className="split-rail-footer" />
      </aside>

      <section className="split-content">
        <div className="fw-panel-head split-step-head">
          <h2>
            Step {currentDef.num}: {currentDef.title}
          </h2>
          <span className={`state-badge ${currentStatus.badgeClass}`}>{currentStatus.badge}</span>
        </div>
        <p className="split-step-subtitle">{currentDef.subtitle}</p>

        {activeStep === 1 ? (
          <Step1ApiAccess
            auth={auth}
            isVaultUnavailable={isVaultUnavailable}
            step1Complete={step1Complete}
            useSelfHosted={useSelfHosted}
            fProviderCustomUrl={fProviderCustomUrl}
            nxapiAuthClientId={nxapiAuthClientId}
            zncaConsentAccepted={zncaConsentAccepted}
            nxapiDraft={nxapiDraft}
            fUrlDraft={fUrlDraft}
            onNxapiDraftChange={setNxapiDraft}
            onFUrlDraftChange={setFUrlDraft}
            onToggleSelfHosted={setUseSelfHosted}
            onSetZncaConsentAccepted={onSetZncaConsentAccepted}
            onSaveHosted={handleSaveHosted}
            onSaveSelfHosted={handleSaveSelfHosted}
            onRevertToHosted={handleRevertToHosted}
          />
        ) : activeStep === 2 ? (
          <Step2WatcherSignIn
            auth={auth}
            phase={phase}
            pollingPaused={pollingPaused}
            isVaultUnavailable={isVaultUnavailable}
            step1Complete={step1Complete}
            pastedUrl={pastedUrl}
            onPastedUrlChange={setPastedUrl}
            onOpenOAuthSystemBrowser={onOpenOAuthSystemBrowser}
            onSubmitManualRedirect={handleManualRedirectSubmit}
            onRetryAuthSession={onRetryAuthSession}
          />
        ) : (
          <Step3DiscordName
            auth={auth}
            isVaultUnavailable={isVaultUnavailable}
            discordDraft={discordDraft}
            onDiscordDraftChange={setDiscordDraft}
            onSaveAndFinish={handleSaveDiscordAndFinish}
            onSkip={handleSkipStep3}
          />
        )}
      </section>
    </>
  );
}
