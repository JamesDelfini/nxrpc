import { useState } from 'react';
import { NXRPC_REPO_URL } from '../shared/constants';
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
  onSetDiscordSwitchClientId: (clientId: string | null) => void;
  onSetDiscordSwitch2ClientId: (clientId: string | null) => void;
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
  onSetDiscordSwitchClientId,
  onSetDiscordSwitch2ClientId,
  onSetGracePeriodSec,
  onRefreshFriends,
  onSelectTargetProfile,
}: FullWindowViewProps) {
  const [payloadOpen, setPayloadOpen] = useState(false);
  const {
    platform,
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
    discordSwitchClientId,
    discordSwitch2ClientId,
  } = shellState;
  const hasAnyDiscordClientId = Boolean(discordSwitchClientId || discordSwitch2ClientId);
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

  const isWindows = platform === 'win32';

  return (
    <div
      className={`fw-shell ${isWindows ? 'fw-platform-win32' : 'fw-platform-darwin'}`}
      data-platform={platform}
    >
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
        <div className="fw-header-actions">
          <a
            href={NXRPC_REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="footer-btn fw-github-link"
          >
            GitHub ↗
          </a>
          {isAuthenticated ? (
            <button type="button" className="footer-btn" onClick={onPollNow}>
              ↻ Poll Now
            </button>
          ) : null}
        </div>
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

            {!hasAnyDiscordClientId ? (
              <div className="fw-alert warning" data-testid="discord-client-id-notice">
                Set a Nintendo Switch or Nintendo Switch 2 Discord Client ID in Settings below to
                publish Rich Presence to Discord.
              </div>
            ) : null}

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
            platform={platform}
            onUpdateSettings={onUpdateSettings}
          />
          <OptionalSettingForm
            inputId="nxapi-auth-client-id"
            label="nxapi-auth Public Client ID (for hosted nxapi-znca-api)"
            inputType="text"
            placeholder="Paste Public Client ID from nxapi-auth.fancy.org.uk"
            submitLabel="Save nxapi-auth ID"
            clearLabel="Clear"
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
            inputId="discord-switch-client-id"
            label="Nintendo Switch Discord Client ID (optional)"
            inputType="text"
            inputMode="numeric"
            placeholder="Discord Application ID named Nintendo Switch"
            submitLabel="Save Switch ID"
            clearLabel="Clear"
            value={discordSwitchClientId}
            activeHint={(val) => `Using Nintendo Switch Discord Client ID: ${val}`}
            defaultHint="Create a Discord App named 'Nintendo Switch' at discord.com/developers/applications and paste its Application ID here."
            onSave={onSetDiscordSwitchClientId}
          />
          <OptionalSettingForm
            inputId="discord-switch2-client-id"
            label="Nintendo Switch 2 Discord Client ID (optional)"
            inputType="text"
            inputMode="numeric"
            placeholder="Discord Application ID named Nintendo Switch 2"
            submitLabel="Save Switch 2 ID"
            clearLabel="Clear"
            value={discordSwitch2ClientId}
            activeHint={(val) => `Using Nintendo Switch 2 Discord Client ID: ${val}`}
            defaultHint="Optional separate Discord App named 'Nintendo Switch 2' (falls back to Nintendo Switch ID if blank)."
            onSave={onSetDiscordSwitch2ClientId}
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
