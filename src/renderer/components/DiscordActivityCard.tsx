import { NXRPC_GITHUB_BUTTON_LABEL, NXRPC_REPO_URL } from '../../shared/constants';
import type { ActivityToggleSettings, PresencePreviewState } from '../../shared/types';
import { formatDuration, getPreviewPresentation } from '../utils/format';
import { getInitials, HttpsImage } from './HttpsImage';

interface DiscordActivityCardProps {
  preview: PresencePreviewState;
  settings: ActivityToggleSettings;
  nowMs: number;
  hasCustomDiscordClientId?: boolean;
}

function FallbackArtwork({ gameName }: { gameName: string | null }) {
  if (!gameName) {
    return (
      <svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true">
        <rect width="64" height="64" fill="#242731" />
        <circle cx="32" cy="32" r="10" fill="none" stroke="#6c7486" strokeWidth="2.5" />
      </svg>
    );
  }
  const initials = getInitials(gameName, 3);

  return (
    <svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true">
      <defs>
        <linearGradient id="nxrpcArtGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#e52521" />
          <stop offset="100%" stopColor="#f59e0b" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" fill="url(#nxrpcArtGrad)" />
      <circle cx="32" cy="30" r="16" fill="rgba(255,255,255,0.2)" />
      <text
        x="32"
        y="35"
        textAnchor="middle"
        fill="#fff"
        fontSize="13"
        fontWeight="800"
        fontFamily="system-ui"
      >
        {initials}
      </text>
    </svg>
  );
}

export function DiscordActivityCard({
  preview,
  settings,
  nowMs,
  hasCustomDiscordClientId = false,
}: DiscordActivityCardProps) {
  const presentation = getPreviewPresentation(preview, nowMs);
  const hasGame = Boolean(preview.gameName);
  const elapsedSec =
    hasGame && preview.startedAtEpochMs != null
      ? Math.max(0, Math.floor((nowMs - preview.startedAtEpochMs) / 1000))
      : null;

  const appTitle = hasCustomDiscordClientId ? `Nintendo ${preview.platform ?? 'Switch'}` : 'nxrpc';
  const stateLine = hasGame
    ? settings.showSysDescription && preview.sysDescription
      ? preview.sysDescription
      : null
    : 'Online · Home Menu';

  return (
    <div className={`discord-card ${presentation.dimmed ? 'dimmed' : ''}`}>
      <div className="discord-card-top">
        <span className="discord-eyebrow">{hasGame ? 'Playing' : 'Target Profile'}</span>
        <span role="status" className={`state-badge ${presentation.badgeClass}`}>
          {presentation.badgeText}
        </span>
      </div>

      <div className="discord-body">
        <div className="discord-art-wrap">
          <div className="discord-art">
            <HttpsImage
              src={preview.imageUri}
              alt={preview.gameName ?? 'Game artwork'}
              className="discord-art-img"
              fallback={<FallbackArtwork gameName={preview.gameName} />}
            />
          </div>
        </div>

        <div className="discord-meta">
          <div className="discord-game">{hasGame ? appTitle : 'Not in a game'}</div>
          {hasGame ? <div className="discord-details">{preview.gameName}</div> : null}
          {stateLine ? <div className="discord-sub">{stateLine}</div> : null}
          {elapsedSec != null ? (
            <div className="discord-timer">{formatDuration(elapsedSec)} elapsed</div>
          ) : null}
        </div>
      </div>

      {hasGame && settings.showGithubButton ? (
        <div className="discord-buttons">
          <a
            href={NXRPC_REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="discord-activity-btn"
          >
            {NXRPC_GITHUB_BUTTON_LABEL}
          </a>
        </div>
      ) : null}
    </div>
  );
}
