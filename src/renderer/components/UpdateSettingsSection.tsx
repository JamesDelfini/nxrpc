import { NXRPC_RELEASES_URL } from '../../shared/constants';
import type { AppUpdateState } from '../../shared/types';

function shouldShowUpdateNotice(update: AppUpdateState): boolean {
  const isNoticeableStatus = update.status === 'available' || update.status === 'ready';
  const hasUndismissedVersion =
    Boolean(update.latestVersion) && update.dismissedVersion !== update.latestVersion;
  const shouldDisplay = isNoticeableStatus && hasUndismissedVersion;
  return shouldDisplay;
}

interface UpdateBannerProps {
  update: AppUpdateState;
  autoUpdate: boolean;
  onDownloadUpdate: () => void;
  onInstallUpdate: () => void;
  onDismissUpdate: () => void;
}

export function UpdateBanner({
  update,
  autoUpdate,
  onDownloadUpdate,
  onInstallUpdate,
  onDismissUpdate,
}: UpdateBannerProps) {
  if (!shouldShowUpdateNotice(update)) {
    return null;
  }
  const releaseHref = update.releaseUrl ?? NXRPC_RELEASES_URL;
  const isReady = update.status === 'ready';
  const canDownloadInApp = Boolean(update.assetName) && !update.manualActionOnly;

  return (
    <div
      className={`fw-alert ${isReady ? 'success' : 'info'} fw-update-banner`}
      role="status"
      data-testid="update-banner"
    >
      <div className="fw-update-banner-row">
        <div>
          {isReady ? (
            <>
              <strong>nxrpc v{update.latestVersion} is ready</strong>{' '}
              <span>
                {update.manualActionOnly
                  ? '(open installer to finish updating)'
                  : autoUpdate
                    ? '(applies on next quit or click Restart & Update)'
                    : '(click Restart & Update when ready)'}
              </span>
            </>
          ) : (
            <>
              <strong>Update available:</strong> v{update.currentVersion} → v{update.latestVersion}
            </>
          )}
        </div>
        <div className="fw-update-actions">
          <a href={releaseHref} target="_blank" rel="noreferrer" className="footer-btn">
            Release Notes ↗
          </a>
          {isReady ? (
            <button type="button" className="fw-primary-btn" onClick={onInstallUpdate}>
              {update.manualActionOnly
                ? update.assetKind === 'dmg'
                  ? 'Open Installer'
                  : 'Open Releases'
                : 'Restart & Update'}
            </button>
          ) : canDownloadInApp ? (
            <button type="button" className="fw-primary-btn" onClick={onDownloadUpdate}>
              Download &amp; Update
            </button>
          ) : (
            <a href={releaseHref} target="_blank" rel="noreferrer" className="fw-primary-btn fw-link-btn">
              Open Releases ↗
            </a>
          )}
          <button type="button" className="footer-btn" onClick={onDismissUpdate}>
            Later
          </button>
        </div>
      </div>
    </div>
  );
}

interface UpdateSettingsSectionProps {
  update: AppUpdateState;
  autoUpdate: boolean;
  onCheckForUpdates: () => void;
  onDownloadUpdate: () => void;
  onInstallUpdate: () => void;
  onDismissUpdate: () => void;
}

export function UpdateSettingsSection({
  update,
  autoUpdate,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallUpdate,
  onDismissUpdate,
}: UpdateSettingsSectionProps) {
  const isBusy =
    update.status === 'checking' ||
    update.status === 'downloading' ||
    update.status === 'verifying' ||
    update.status === 'applying';
  const releaseHref = update.releaseUrl ?? NXRPC_RELEASES_URL;
  const canDownloadInApp = Boolean(update.assetName) && !update.manualActionOnly;

  return (
    <div className="fw-update-section" data-testid="update-settings-section">
      <div className="fw-update-row">
        <div>
          <div className="fw-field-label">App Updates · Current version v{update.currentVersion}</div>
          <div className="fw-field-hint" data-testid="update-status-text">
            {update.status === 'idle'
              ? autoUpdate
                ? 'Checks automatically on launch and every 6 hours.'
                : 'Checks automatically; downloads only when you choose.'
              : null}
            {update.status === 'checking' ? 'Checking for updates…' : null}
            {update.status === 'up_to_date' ? `You're up to date (v${update.currentVersion}).` : null}
            {update.status === 'available'
              ? update.manualActionOnly
                ? `Update v${update.latestVersion} is available. Download manually from GitHub Releases.`
                : `Update v${update.latestVersion} is available.`
              : null}
            {update.status === 'downloading'
              ? `Downloading v${update.latestVersion}… ${update.downloadProgress ?? 0}%`
              : null}
            {update.status === 'verifying'
              ? `Verifying SHA-256 checksum for v${update.latestVersion}…`
              : null}
            {update.status === 'ready'
              ? update.manualActionOnly
                ? `v${update.latestVersion} is downloaded. Open the installer to update.`
                : autoUpdate
                  ? `v${update.latestVersion} is ready. Applies on next quit or Restart & Update.`
                  : `v${update.latestVersion} is ready to install.`
              : null}
            {update.status === 'applying' ? `Installing v${update.latestVersion}…` : null}
            {update.status === 'error' ? update.errorMessage ?? 'Unable to check for updates.' : null}
          </div>
        </div>
        <div className="fw-update-actions">
          {update.status === 'ready' ? (
            <button type="button" className="fw-primary-btn" onClick={onInstallUpdate}>
              {update.manualActionOnly
                ? update.assetKind === 'dmg'
                  ? 'Open Installer'
                  : 'Open Releases'
                : 'Restart & Update'}
            </button>
          ) : null}
          {update.status === 'available' && canDownloadInApp ? (
            <button type="button" className="fw-primary-btn" onClick={onDownloadUpdate}>
              Download &amp; Update
            </button>
          ) : null}
          {(update.status === 'available' || update.status === 'ready') && update.latestVersion ? (
            <a href={releaseHref} target="_blank" rel="noreferrer" className="footer-btn">
              Release Notes ↗
            </a>
          ) : null}
          {(update.status === 'available' || update.status === 'ready') &&
          update.latestVersion &&
          update.dismissedVersion !== update.latestVersion ? (
            <button type="button" className="footer-btn" onClick={onDismissUpdate}>
              Later
            </button>
          ) : null}
          <button
            type="button"
            className="footer-btn"
            disabled={isBusy}
            onClick={onCheckForUpdates}
          >
            {update.status === 'checking'
              ? 'Checking…'
              : update.status === 'error'
                ? 'Retry Check'
                : 'Check for Updates'}
          </button>
        </div>
      </div>
      {update.status === 'downloading' ? (
        <div className="fw-update-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={update.downloadProgress ?? 0}>
          <div
            className="fw-update-progress-fill"
            style={{ width: `${Math.min(100, Math.max(0, update.downloadProgress ?? 0))}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}
