import { useEffect } from 'react';
import { getEncryptionUnavailableBanner } from '../shared/credentialCopy';
import type { ActivityToggleSettings, AppShellState } from '../shared/types';
import { DiscordActivityCard } from './components/DiscordActivityCard';
import { FriendAvatar } from './components/FriendAvatar';
import { ActivityToggleList } from './components/ToggleSwitch';
import { formatSanitizedPresence, getPreviewPresentation, getSyncedSecondsAgo } from './utils/format';

interface PopoverViewProps {
  shellState: AppShellState;
  nowMs: number;
  onUpdateSettings: (patch: Partial<ActivityToggleSettings>) => void;
  onPollNow: () => void;
  onOpenFullWindow: () => void;
  onInstallUpdate: () => void;
  onHidePopover: () => void;
  onQuit: () => void;
}

function getPopoverBannerText(shellState: AppShellState): string | null {
  const { auth, target, polling } = shellState;
  if (auth.status === 'reauth_required') {
    return auth.reauthPrompt ?? 'Re-authenticate Watcher Account';
  }
  if (auth.status === 'transient_error') {
    return 'Polling paused · Auth refresh error · Open Full Window';
  }
  if (auth.status === 'vault_unavailable') {
    return getEncryptionUnavailableBanner(shellState.platform);
  }
  if (auth.status === 'unauthenticated' || auth.status === 'signing_in') {
    return 'Watcher Account setup required';
  }
  if (target.notFoundOnFriendList) {
    return 'Target Profile not found on friend list';
  }
  if ((polling.status === 'backoff' || polling.status === 'paused') && polling.errorMessage) {
    return polling.errorMessage;
  }
  if (!target.selectedNsaId) {
    return 'Select Target Profile · Choose in Full Window';
  }
  return null;
}

export function PopoverView({
  shellState,
  nowMs,
  onUpdateSettings,
  onPollNow,
  onOpenFullWindow,
  onInstallUpdate,
  onHidePopover,
  onQuit,
}: PopoverViewProps) {
  const { platform, preview, settings, auth, target, update } = shellState;
  const presentation = getPreviewPresentation(preview, nowMs);
  const syncedAgo = getSyncedSecondsAgo(preview, nowMs);
  const authBannerText = getPopoverBannerText(shellState);
  const openWindowShortcut = platform === 'darwin' ? '⌘O' : 'Ctrl+O';
  const showUpdateBanner =
    (update.status === 'ready' || update.status === 'available') &&
    Boolean(update.latestVersion) &&
    update.dismissedVersion !== update.latestVersion;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        onOpenFullWindow();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        onHidePopover();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onOpenFullWindow, onHidePopover]);

  return (
    <div className="popover popover-vB" role="dialog" aria-label="nxrpc menu bar popover">
      <div className="vB-topbar">
        <div className="vB-brand">
          <span className={`dot ${presentation.dotClass}`} />
          <span>nxrpc</span>
          <span className="vB-sync">· Synced {syncedAgo}s ago</span>
        </div>
        <div className="vB-icon-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={onPollNow}
            title="Poll Now"
            aria-label="Poll Now"
          >
            ↻
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => onUpdateSettings({ publishRpc: !settings.publishRpc })}
            title={settings.publishRpc ? 'Pause RPC' : 'Resume RPC'}
            aria-label={settings.publishRpc ? 'Pause RPC' : 'Resume RPC'}
          >
            {settings.publishRpc ? '❚❚' : '▶'}
          </button>
        </div>
      </div>

      {auth.status === 'authenticated' && target.profile ? (
        <div className="vB-target-strip" data-testid="popover-target-profile">
          <div className="vB-target-identity">
            <FriendAvatar name={target.profile.name} imageUri={target.profile.imageUri} size="sm" />
            <span className="vB-target-name">{target.profile.name}</span>
          </div>
          <span className="vB-target-presence">
            {formatSanitizedPresence(target.profile, { includeGameName: false })}
          </span>
        </div>
      ) : null}

      <DiscordActivityCard
        preview={preview}
        settings={settings}
        nowMs={nowMs}
        hasCustomDiscordClientId={Boolean(shellState.discordClientId)}
      />

      {authBannerText ? (
        <button type="button" className="vB-auth-banner" onClick={onOpenFullWindow}>
          {authBannerText}
        </button>
      ) : null}

      {showUpdateBanner ? (
        <button
          type="button"
          className="vB-update-banner"
          data-testid="popover-update-banner"
          onClick={
            update.status === 'ready' && !update.manualActionOnly
              ? onInstallUpdate
              : onOpenFullWindow
          }
        >
          {update.status === 'ready'
            ? update.manualActionOnly
              ? `v${update.latestVersion} ready · Open installer`
              : `v${update.latestVersion} ready · Restart & Update`
            : `Update v${update.latestVersion} available`}
        </button>
      ) : null}

      <ActivityToggleList settings={settings} onUpdateSettings={onUpdateSettings} />

      <div className="popover-footer">
        <button type="button" className="footer-btn" onClick={onOpenFullWindow}>
          Open Full Window <span className="kbd">{openWindowShortcut}</span>
        </button>
        <button type="button" className="footer-btn" onClick={onQuit}>
          Quit
        </button>
      </div>
    </div>
  );
}
