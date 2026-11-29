import { useEffect } from 'react';
import type { ActivityToggleSettings, AppShellState } from '../shared/types';
import { DiscordActivityCard } from './components/DiscordActivityCard';
import { ActivityToggleList } from './components/ToggleSwitch';
import { getPreviewPresentation } from './utils/format';

interface PopoverViewProps {
  shellState: AppShellState;
  nowMs: number;
  onUpdateSettings: (patch: Partial<ActivityToggleSettings>) => void;
  onPollNow: () => void;
  onOpenFullWindow: () => void;
  onHidePopover: () => void;
  onQuit: () => void;
}

export function PopoverView({
  shellState,
  nowMs,
  onUpdateSettings,
  onPollNow,
  onOpenFullWindow,
  onHidePopover,
  onQuit,
}: PopoverViewProps) {
  const { preview, settings } = shellState;
  const presentation = getPreviewPresentation(preview);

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
          <span className="vB-sync">· Synced {preview.syncedSecondsAgo}s ago</span>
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

      <DiscordActivityCard preview={preview} settings={settings} nowMs={nowMs} />

      <ActivityToggleList settings={settings} onUpdateSettings={onUpdateSettings} />

      <div className="popover-footer">
        <button type="button" className="footer-btn" onClick={onOpenFullWindow}>
          Open Full Window <span className="kbd">⌘O</span>
        </button>
        <button type="button" className="footer-btn" onClick={onQuit}>
          Quit
        </button>
      </div>
    </div>
  );
}
