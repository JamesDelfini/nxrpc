import { useEffect, useState } from 'react';
import type { ActivityToggleSettings, PresencePreviewState } from '../../shared/types';
import { formatDuration, getPreviewPresentation } from '../utils/format';

interface DiscordActivityCardProps {
  preview: PresencePreviewState;
  settings: ActivityToggleSettings;
  nowMs: number;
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
  const initials = gameName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('');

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
        {initials || 'NX'}
      </text>
    </svg>
  );
}

export function DiscordActivityCard({ preview, settings, nowMs }: DiscordActivityCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [preview.imageUri]);
  const presentation = getPreviewPresentation(preview, nowMs);
  const hasGame = Boolean(preview.gameName);
  const elapsedSec =
    hasGame && preview.startedAtEpochMs != null
      ? Math.max(0, Math.floor((nowMs - preview.startedAtEpochMs) / 1000))
      : null;

  const badgeKey = preview.platform === 'Switch 2' ? 'ns2' : 'ns1';
  const badgeCode = preview.platform === 'Switch 2' ? 'S2' : 'NS';
  const canRenderHttpsImage = Boolean(preview.imageUri && preview.imageUri.startsWith('https://'));
  const subtitle = hasGame
    ? settings.showSysDescription && preview.sysDescription
      ? preview.sysDescription
      : `Nintendo ${preview.platform ?? 'Switch'}`
    : 'Online · Home Menu';

  return (
    <div className={`discord-card ${presentation.dimmed ? 'dimmed' : ''}`}>
      <div className="discord-card-top">
        <span className="discord-eyebrow">{hasGame ? 'Playing a game' : 'Target Profile'}</span>
        <span role="status" className={`state-badge ${presentation.badgeClass}`}>
          {presentation.badgeText}
        </span>
      </div>

      <div className="discord-body">
        <div className="discord-art-wrap">
          <div className="discord-art">
            {canRenderHttpsImage && preview.imageUri && !imgFailed ? (
              <img
                src={preview.imageUri}
                alt={preview.gameName ?? 'Game artwork'}
                className="discord-art-img"
                onError={() => setImgFailed(true)}
              />
            ) : (
              <FallbackArtwork gameName={preview.gameName} />
            )}
          </div>
          {hasGame && settings.showConsoleBadge && preview.platform ? (
            <div className={`console-badge ${badgeKey}`} title={`Nintendo ${preview.platform}`}>
              {badgeCode}
            </div>
          ) : null}
        </div>

        <div className="discord-meta">
          <div className="discord-game">{preview.gameName ?? 'Not in a game'}</div>
          <div className="discord-sub">{subtitle}</div>
          {elapsedSec != null ? (
            <div className="discord-timer">{formatDuration(elapsedSec)} elapsed</div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
