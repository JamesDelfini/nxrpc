import { useRef, useState, type ReactNode } from 'react';
import { NXRPC_REPO_URL } from '../shared/constants';
import type { ActivityToggleSettings, AppShellState } from '../shared/types';
import { DiscordActivityCard } from './components/DiscordActivityCard';
import { FriendPickerPanel } from './components/FriendPickerPanel';
import { GracePeriodSettingsForm } from './components/GracePeriodSettingsForm';
import { OptionalSettingForm } from './components/OptionalSettingForm';
import {
  DiscordAppGuideBox,
  NXAPI_AUTH_CLIENTS_URL,
  NxapiAuthGuideBox,
  UnofficialDisclaimerFooter,
} from './components/SetupGuides';
import { ActivityToggleList } from './components/ToggleSwitch';
import { UpdateBanner, UpdateSettingsSection } from './components/UpdateSettingsSection';
import { WatcherOnboardingPanel } from './components/WatcherOnboardingPanel';
import { getPreviewPresentation, getSyncedSecondsAgo } from './utils/format';

interface SettingsGuideDisclosureProps {
  label: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}

function SettingsGuideDisclosure({
  label,
  open,
  onToggle,
  children,
}: SettingsGuideDisclosureProps) {
  return (
    <div className="settings-disclosure">
      <button
        type="button"
        className="settings-disclosure-btn"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span>{label}</span>
        <span>{open ? '▾' : '▸'}</span>
      </button>
      {open ? <div className="settings-disclosure-body">{children}</div> : null}
    </div>
  );
}

interface FullWindowViewProps {
  shellState: AppShellState;
  nowMs: number;
  onUpdateSettings: (patch: Partial<ActivityToggleSettings>) => void;
  onPollNow: () => void;
  onOpenOAuthSystemBrowser: () => void;
  onSubmitOAuthRedirectUrl: (url: string) => void;
  onRetryAuthSession: () => void;
  onSignOut: () => void;
  onSetFProviderUrl: (url: string | null) => Promise<AppShellState>;
  onSetNxapiAuthClientId: (clientId: string | null) => void;
  onSetZncaConsentAccepted: (accepted: boolean) => void;
  onSetDiscordClientId: (clientId: string | null) => void | Promise<void>;
  onCompleteOnboarding: () => void;
  onSetGracePeriodSec: (seconds: number) => void;
  onRefreshFriends: () => void;
  onSelectTargetProfile: (nsaId: string) => void;
  onCheckForUpdates: () => void;
  onDownloadUpdate: () => void;
  onInstallUpdate: () => void;
  onDismissUpdate: () => void;
}

export function FullWindowView({
  shellState,
  nowMs,
  onUpdateSettings,
  onPollNow,
  onOpenOAuthSystemBrowser,
  onSubmitOAuthRedirectUrl,
  onRetryAuthSession,
  onSignOut,
  onSetFProviderUrl,
  onSetNxapiAuthClientId,
  onSetZncaConsentAccepted,
  onSetDiscordClientId,
  onCompleteOnboarding,
  onSetGracePeriodSec,
  onRefreshFriends,
  onSelectTargetProfile,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallUpdate,
  onDismissUpdate,
}: FullWindowViewProps) {
  const [payloadOpen, setPayloadOpen] = useState(false);
  const [nxapiGuideOpen, setNxapiGuideOpen] = useState(false);
  const [discordGuideOpen, setDiscordGuideOpen] = useState(false);
  const discordSectionRef = useRef<HTMLDivElement | null>(null);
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
    onboardingCompleted,
    discordClientId,
    update,
  } = shellState;
  const hasCustomDiscordClientId = Boolean(discordClientId);
  const presentation = getPreviewPresentation(preview, nowMs);
  const syncedAgo = getSyncedSecondsAgo(preview, nowMs);
  const isAuthenticated = auth.status === 'authenticated';
  const showOnboarding = !isAuthenticated || !onboardingCompleted;
  const activeTargetLabel = target.profile
    ? `${target.profile.name} · ${presentation.presenceLabel} · Synced ${syncedAgo}s ago`
    : target.notFoundOnFriendList
      ? `Target Profile not found on friend list · Synced ${syncedAgo}s ago`
      : preview.gameName
        ? `${preview.targetName} · ${presentation.presenceLabel} · Synced ${syncedAgo}s ago`
        : `Select a Target Profile · Synced ${syncedAgo}s ago`;

  const headerSubtitle = showOnboarding
    ? onboardingCompleted
      ? 'Watcher Account Re-Authentication'
      : 'Guided Setup'
    : activeTargetLabel;
  const headerDotClass = isAuthenticated
    ? presentation.dotClass
    : auth.status === 'transient_error'
      ? 'warning'
      : 'idle';
  const isWindows = platform === 'win32';

  return (
    <div
      className={`fw-shell ${isWindows ? 'fw-platform-win32' : 'fw-platform-darwin'}`}
      data-platform={platform}
    >
      <header className="fw-header">
        <div className="fw-brand">
          <span className={`dot ${headerDotClass}`} />
          <div>
            <div className="fw-title">nxrpc</div>
            <div className="fw-subtitle">{headerSubtitle}</div>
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
          {!showOnboarding ? (
            <button type="button" className="footer-btn" onClick={onPollNow}>
              ↻ Poll Now
            </button>
          ) : null}
        </div>
      </header>

      <main className={showOnboarding ? 'fw-main split-mode' : 'fw-main'}>
        {showOnboarding ? (
          <WatcherOnboardingPanel
            platform={platform}
            auth={auth}
            pollingPaused={polling.status === 'paused'}
            onboardingCompleted={onboardingCompleted}
            fProviderCustomUrl={fProviderCustomUrl}
            nxapiAuthClientId={nxapiAuthClientId}
            zncaConsentAccepted={zncaConsentAccepted}
            discordClientId={discordClientId}
            onOpenOAuthSystemBrowser={onOpenOAuthSystemBrowser}
            onSubmitOAuthRedirectUrl={onSubmitOAuthRedirectUrl}
            onRetryAuthSession={onRetryAuthSession}
            onSetFProviderUrl={onSetFProviderUrl}
            onSetNxapiAuthClientId={onSetNxapiAuthClientId}
            onSetZncaConsentAccepted={onSetZncaConsentAccepted}
            onSetDiscordClientId={onSetDiscordClientId}
            onCompleteOnboarding={onCompleteOnboarding}
          />
        ) : (
          <>
            <UpdateBanner
              update={update}
              autoUpdate={settings.autoUpdate}
              onDownloadUpdate={onDownloadUpdate}
              onInstallUpdate={onInstallUpdate}
              onDismissUpdate={onDismissUpdate}
            />
            <section className="fw-panel">
            <div className="fw-panel-head">
              <h2>Live Discord Preview</h2>
            </div>

            <DiscordActivityCard
              preview={preview}
              settings={settings}
              nowMs={nowMs}
              hasCustomDiscordClientId={hasCustomDiscordClientId}
            />

            {!hasCustomDiscordClientId ? (
              <div className="fw-alert info fw-discord-tip" data-testid="discord-client-id-notice">
                <div className="fw-discord-tip-row">
                  <span>
                    Showing as <strong>nxrpc</strong> on Discord by default. Want Discord to display
                    a custom name like <strong>Nintendo Switch</strong> or{' '}
                    <strong>Nintendo Switch 2</strong> instead? Set a Custom Discord Client ID in
                    Settings below.
                  </span>
                  <button
                    type="button"
                    className="footer-btn fw-discord-jump-btn"
                    onClick={() => {
                      setDiscordGuideOpen(true);
                      discordSectionRef.current?.scrollIntoView?.({
                        behavior: 'smooth',
                        block: 'nearest',
                      });
                    }}
                  >
                    Set up Custom Discord ID →
                  </button>
                </div>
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
              defaultHint={`Register a free Public client at ${NXAPI_AUTH_CLIENTS_URL} and paste its Client ID here.`}
              onSave={onSetNxapiAuthClientId}
            />
            <SettingsGuideDisclosure
              label="How to get an nxapi-auth Public Client ID"
              open={nxapiGuideOpen}
              onToggle={() => setNxapiGuideOpen((prev) => !prev)}
            >
              <NxapiAuthGuideBox />
            </SettingsGuideDisclosure>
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
            <div ref={discordSectionRef}>
              <OptionalSettingForm
                inputId="discord-client-id"
                label="Custom Discord Client ID (optional)"
                inputType="text"
                inputMode="numeric"
                placeholder="Paste Discord Application ID (e.g. named Nintendo Switch 2)"
                submitLabel="Save Discord ID"
                clearLabel="Use Default (nxrpc)"
                value={discordClientId}
                activeHint={(val) =>
                  `Using custom Discord Client ID: ${val} (clear to revert to built-in nxrpc)`
                }
                defaultHint="Default: built-in nxrpc Discord app. To show a custom name like 'Nintendo Switch' or 'Nintendo Switch 2' instead of nxrpc, create an app at discord.com/developers/applications and paste its Application ID here."
                onSave={onSetDiscordClientId}
              />
              <SettingsGuideDisclosure
                label="How to get a Custom Discord Application ID"
                open={discordGuideOpen}
                onToggle={() => setDiscordGuideOpen((prev) => !prev)}
              >
                <DiscordAppGuideBox />
              </SettingsGuideDisclosure>
            </div>
            {auth.errorMessage ? (
              <div className="fw-alert error" role="alert">
                {auth.errorMessage}
              </div>
            ) : null}
          </section>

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

          <section className="fw-panel fw-update-panel">
            <UpdateSettingsSection
              update={update}
              autoUpdate={settings.autoUpdate}
              onCheckForUpdates={onCheckForUpdates}
              onDownloadUpdate={onDownloadUpdate}
              onInstallUpdate={onInstallUpdate}
              onDismissUpdate={onDismissUpdate}
            />
          </section>

          <UnofficialDisclaimerFooter />
          </>
        )}
      </main>
    </div>
  );
}
