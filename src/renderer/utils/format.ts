import type { PresencePreviewState } from '../../shared/types';

export function formatDuration(totalSec: number): string {
  const safeSec = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safeSec / 3600);
  const mins = Math.floor((safeSec % 3600) / 60);
  const secs = safeSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export interface PreviewPresentation {
  dotClass: 'live' | 'grace' | 'warning' | 'paused' | 'idle';
  badgeText: string;
  badgeClass: 'live' | 'grace' | 'warning' | '';
  statusLabel: string;
  dimmed: boolean;
}

export function getPreviewPresentation(preview: PresencePreviewState): PreviewPresentation {
  switch (preview.mode) {
    case 'live':
      return {
        dotClass: 'live',
        badgeText: 'Live on Discord',
        badgeClass: 'live',
        statusLabel: 'Live on Discord',
        dimmed: false,
      };
    case 'grace': {
      const rem = preview.graceRemainingSec ?? 0;
      return {
        dotClass: 'grace',
        badgeText: `Grace · ${formatDuration(rem)}`,
        badgeClass: 'grace',
        statusLabel: `Grace Period · ${formatDuration(rem)} left`,
        dimmed: false,
      };
    }
    case 'discord_offline':
      return {
        dotClass: 'warning',
        badgeText: 'Discord Offline',
        badgeClass: 'warning',
        statusLabel: 'Discord Offline · Retrying IPC',
        dimmed: false,
      };
    case 'paused':
      return {
        dotClass: 'paused',
        badgeText: 'Paused',
        badgeClass: '',
        statusLabel: 'RPC Paused',
        dimmed: true,
      };
    case 'idle':
      return {
        dotClass: 'idle',
        badgeText: 'Idle',
        badgeClass: '',
        statusLabel: `Idle · ${preview.targetName} Online`,
        dimmed: true,
      };
  }
}
