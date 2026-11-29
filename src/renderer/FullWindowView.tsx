import { useState } from 'react';
import type { ActivityToggleSettings, AppShellState, PreviewMode } from '../shared/types';
import { DiscordActivityCard } from './components/DiscordActivityCard';
import { DiscordClientIdSettingsForm } from './components/DiscordClientIdSettingsForm';
import { FProviderSettingsForm } from './components/FProviderSettingsForm';
import { FriendPickerPanel } from './components/FriendPickerPanel';
import { GracePeriodSettingsForm } from './components/GracePeriodSettingsForm';
import { ActivityToggleList } from './components/ToggleSwitch';
import { WatcherOnboardingPanel } from './components/WatcherOnboardingPanel';
import { getPreviewPresentation, getSyncedSecondsAgo } from './utils/format';

const PREVIEW_MODE_OPTIONS: Array<{ mode: PreviewMode; label: string }> = [
  { mode: 'live', label: 'Live' },
  { mode: 'grace', label: 'Grace Period' },
  { mode: 'discord_offline', label: 'Discord Offline' },
  { mode: 'paused', label: 'RPC Paused' },
  { mode: 'idle', label: 'Idle' },
];

interface FullWindowViewProps {
  shellState: AppShellState;
  nowMs: number;
  onUpdateSettings: (patch: Partial<ActivityToggleSettings>) => void;
  onPollNow: () => void;
  onSelectStubMode: (mode: PreviewMode) => void;
  onStartOAuthWindow: () => void;
  onOpenOAuthSystemBrowser: () => void;
  onSubmitOAuthRedirectUrl: (url: string) => void;
  onRetryAuthSession: () => void;
  onSignOut: () => void;
  onSetFProviderUrl: (url: string | null) => void;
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
  onSelectStubMode,
  onStartOAuthWindow,
  onOpenOAuthSystemBrowser,
  onSubmitOAuthRedirectUrl,
  onRetryAuthSession,
  onSignOut,
  onSetFProviderUrl,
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
    discordClientId,
  } = shellState;
  const presentation = getPreviewPresentation(preview, nowMs);
  const syncedAgo = getSyncedSecondsAgo(preview, nowMs);
  const isAuthenticated = auth.status === 'authenticated';
  const activeTargetLabel = target.profile
    ? `${target.profile.name} · ${presentation.statusLabel} · Synced ${syncedAgo}s ago`
    : target.notFoundOnFriendList
      ? `Target Profile not found on friend list · Synced ${syncedAgo}s ago`
      : preview.gameName
        ? `${preview.targetName} · ${presentation.statusLabel} · Synced ${syncedAgo}s ago`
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
            onStartOAuthWindow={onStartOAuthWindow}
            onOpenOAuthSystemBrowser={onOpenOAuthSystemBrowser}
            onSubmitOAuthRedirectUrl={onSubmitOAuthRedirectUrl}
            onRetryAuthSession={onRetryAuthSession}
          />
        ) : (
          <section className="fw-panel">
            <div className="fw-panel-head">
              <h2>Live Discord Preview</h2>
              <div className="fw-mode-pills" role="group" aria-label="Preview Mode Stub">
                {PREVIEW_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.mode}
                    type="button"
                    className={`fw-mode-pill ${preview.mode === opt.mode ? 'active' : ''}`}
                    onClick={() => onSelectStubMode(opt.mode)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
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
            hideErrorBanner={polling.status === 'backoff' && Boolean(polling.errorMessage)}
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
          <FProviderSettingsForm
            customUrl={fProviderCustomUrl}
            onSaveCustomUrl={onSetFProviderUrl}
          />
          <GracePeriodSettingsForm
            gracePeriodSec={gracePeriodSec}
            onSaveGracePeriodSec={onSetGracePeriodSec}
          />
          <DiscordClientIdSettingsForm
            discordClientId={discordClientId}
            onSaveDiscordClientId={onSetDiscordClientId}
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
