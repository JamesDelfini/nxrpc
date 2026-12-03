import { useState } from 'react';
import { DEFAULT_DISCORD_CLIENT_ID } from '../shared/constants';
import type { ActivityToggleSettings, AppShellState } from '../shared/types';
import { DiscordActivityCard } from './components/DiscordActivityCard';
import { FriendPickerPanel } from './components/FriendPickerPanel';
import { GracePeriodSettingsForm } from './components/GracePeriodSettingsForm';
import { OptionalSettingForm } from './components/OptionalSettingForm';
import { ActivityToggleList } from './components/ToggleSwitch';
import { WatcherOnboardingPanel } from './components/WatcherOnboardingPanel';
import { getPreviewPresentation, getSyncedSecondsAgo } from './utils/format';

interface FullWindowViewProps {
  shellState: AppShellState;
  nowMs: number;
  onUpdateSettings: (patch: Partial<ActivityToggleSettings>) => void;
  onPollNow: () => void;
  onStartOAuthWindow: () => void;
  onOpenOAuthSystemBrowser: () => void;
  onSubmitOAuthRedirectUrl: (url: string) => void;
  onRetryAuthSession: () => void;
  onSignOut: () => void;
  onSetFProviderUrl: (url: string | null) => void;
  onSetNxapiAuthClientId: (clientId: string | null) => void;
  onSetZncaConsentAccepted: (accepted: boolean) => void;
  onSetDiscordClientId: (clientId: string | null) => void;
  onSetGracePeriodSec: (seconds: number) => void;
  onRefreshFriends: () => void;
  onSelectTargetProfile: (nsaId: string) => void;
}

export function FullWindowView({
  shellState,
  nowMs,
  onUpdateSettings,
  onPollNow,
  onStartOAuthWindow,
  onOpenOAuthSystemBrowser,
  onSubmitOAuthRedirectUrl,
  onRetryAuthSession,
  onSignOut,
  onSetFProviderUrl,
  onSetNxapiAuthClientId,
  onSetZncaConsentAccepted,
  onSetDiscordClientId,
  onSetGracePeriodSec,
  onRefreshFriends,
  onSelectTargetProfile,
}: FullWindowViewProps) {
  const [payloadOpen, setPayloadOpen] = useState(false);
  const {
    preview,
    settings,
    auth,
    target,
    friends,
    polling,
    gracePeriodSec,
    fProviderCustomUrl,
    nxapiAuthClientId,
    zncaConsentAccepted,
    discordClientId,
  } = shellState;
  const presentation = getPreviewPresentation(preview, nowMs);
  const syncedAgo = getSyncedSecondsAgo(preview, nowMs);
  const isAuthenticated = auth.status === 'authenticated';
  const activeTargetLabel = target.profile
    ? `${target.profile.name} · ${presentation.presenceLabel} · Synced ${syncedAgo}s ago`
    : target.notFoundOnFriendList
      ? `Target Profile not found on friend list · Synced ${syncedAgo}s ago`
      : preview.gameName
        ? `${preview.targetName} · ${presentation.presenceLabel} · Synced ${syncedAgo}s ago`
        : `Select a Target Profile · Synced ${syncedAgo}s ago`;

  return (
    <div className="fw-shell">
      <header className="fw-header">
        <div className="fw-brand">
          <span className={`dot ${isAuthenticated ? presentation.dotClass : 'idle'}`} />
          <div>
            <div className="fw-title">nxrpc</div>
            <div className="fw-subtitle">
              {isAuthenticated ? activeTargetLabel : 'Watcher Account Setup'}
            </div>
          </div>
        </div>
        {isAuthenticated ? (
          <button type="button" className="footer-btn" onClick={onPollNow}>
            ↻ Poll Now
          </button>
        ) : null}
      </header>

      <main className="fw-main">
        {!isAuthenticated ? (
          <WatcherOnboardingPanel
            auth={auth}
            pollingPaused={polling.status === 'paused'}
            fProviderCustomUrl={fProviderCustomUrl}
            nxapiAuthClientId={nxapiAuthClientId}
            zncaConsentAccepted={zncaConsentAccepted}
            onStartOAuthWindow={onStartOAuthWindow}
            onOpenOAuthSystemBrowser={onOpenOAuthSystemBrowser}
            onSubmitOAuthRedirectUrl={onSubmitOAuthRedirectUrl}
            onRetryAuthSession={onRetryAuthSession}
            onSetNxapiAuthClientId={onSetNxapiAuthClientId}
            onSetZncaConsentAccepted={onSetZncaConsentAccepted}
          />
        ) : (
          <section className="fw-panel">
            <div className="fw-panel-head">
              <h2>Live Discord Preview</h2>
            </div>

            <DiscordActivityCard preview={preview} settings={settings} nowMs={nowMs} />

            {(polling.status === 'backoff' || polling.status === 'paused') && polling.errorMessage ? (
              <div className="fw-alert warning fw-polling-alert" role="alert" data-testid="polling-status-banner">
                {polling.errorMessage}
              </div>
            ) : null}

            <div className="fw-drawer">
              <button
                type="button"
                className="fw-drawer-toggle"
                aria-expanded={payloadOpen}
                onClick={() => setPayloadOpen((prev) => !prev)}
              >
                <span>Raw RPC Payload</span>
                <span>{payloadOpen ? '▾' : '▸'}</span>
              </button>
              {payloadOpen ? (
                <pre className="fw-payload-json" data-testid="raw-rpc-payload">
                  {preview.outgoingDiscordPayload
                    ? JSON.stringify(preview.outgoingDiscordPayload, null, 2)
                    : 'null // No activity published to Discord'}
                </pre>
              ) : null}
            </div>
          </section>
        )}

        {isAuthenticated ? (
          <FriendPickerPanel
            friends={friends}
            target={target}
            hideErrorBanner={
              (polling.status === 'backoff' || polling.status === 'paused') &&
              Boolean(polling.errorMessage)
            }
            onRefreshFriends={onRefreshFriends}
            onSelectTargetProfile={onSelectTargetProfile}
          />
        ) : null}

        <section className="fw-panel">
          <div className="fw-panel-head">
            <h2>Activity &amp; System Settings</h2>
          </div>
          <ActivityToggleList
            settings={settings}
            includeSystemToggles
            onUpdateSettings={onUpdateSettings}
          />
          <OptionalSettingForm
            inputId="nxapi-auth-client-id"
            label="nxapi-auth Public Client ID (for hosted nxapi-znca-api)"
            inputType="text"
            placeholder="Paste Public Client ID from nxapi-auth.fancy.org.uk"
            submitLabel="Save nxapi-auth ID"
            value={nxapiAuthClientId}
            activeHint={(val) => `Using nxapi-auth Public Client ID: ${val}`}
            defaultHint="Register a free Public client at https://nxapi-auth.fancy.org.uk/ and paste its Client ID here (or set NXAPI_AUTH_CLIENT_ID)."
            onSave={onSetNxapiAuthClientId}
          />
          <OptionalSettingForm
            inputId="custom-f-provider-url"
            label="Custom f-Provider URL (optional self-hosted nxapi-znca-api)"
            inputType="url"
            placeholder="https://your-znca-server.example/api/znca"
            submitLabel="Save Provider URL"
            value={fProviderCustomUrl}
            activeHint={(val) => `Using custom f provider: ${val}`}
            defaultHint="Default: hosted nxapi-znca-api (Coral v4 + nxapi-auth OAuth 2.0)."
            onSave={onSetFProviderUrl}
          />
          <GracePeriodSettingsForm
            gracePeriodSec={gracePeriodSec}
            onSaveGracePeriodSec={onSetGracePeriodSec}
          />
          <OptionalSettingForm
            inputId="discord-client-id"
            label="Custom Discord Client ID (optional)"
            inputType="text"
            inputMode="numeric"
            placeholder={DEFAULT_DISCORD_CLIENT_ID}
            submitLabel="Save Client ID"
            value={discordClientId}
            activeHint={(val) => `Using custom Discord Client ID: ${val}`}
            defaultHint={`Default: bundled nxrpc Client ID (${DEFAULT_DISCORD_CLIENT_ID}) with Switch / Switch 2 fallback assets.`}
            onSave={onSetDiscordClientId}
          />
          {isAuthenticated && auth.errorMessage ? (
            <div className="fw-alert error" role="alert">
              {auth.errorMessage}
            </div>
          ) : null}
        </section>

        {isAuthenticated ? (
          <section className="fw-panel">
            <div className="fw-panel-head">
              <h2>Watcher Account</h2>
              <span className="state-badge live">Connected</span>
            </div>
            <div className="fw-account-row">
              <div>
                <div className="fw-account-name">
                  {auth.watcherAccount?.displayName ?? 'Watcher Account'}
                </div>
                <div className="fw-account-meta">
                  {auth.watcherAccount
                    ? `${auth.watcherAccount.country} · ${auth.watcherAccount.language}`
                    : 'Active Auth Session'}
                  {auth.activeFProvider ? ` · f provider: ${auth.activeFProvider}` : ''}
                </div>
              </div>
              <button type="button" className="fw-danger-btn" onClick={onSignOut}>
                Sign Out
              </button>
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}
