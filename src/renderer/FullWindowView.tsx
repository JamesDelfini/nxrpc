import { useState } from 'react';
import type { ActivityToggleSettings, AppShellState, PreviewMode } from '../shared/types';
import { DiscordActivityCard } from './components/DiscordActivityCard';
import { ActivityToggleList } from './components/ToggleSwitch';
import { getPreviewPresentation } from './utils/format';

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
}

export function FullWindowView({
  shellState,
  nowMs,
  onUpdateSettings,
  onPollNow,
  onSelectStubMode,
}: FullWindowViewProps) {
  const [payloadOpen, setPayloadOpen] = useState(false);
  const { preview, settings } = shellState;
  const presentation = getPreviewPresentation(preview);

  return (
    <div className="fw-shell">
      <header className="fw-header">
        <div className="fw-brand">
          <span className={`dot ${presentation.dotClass}`} />
          <div>
            <div className="fw-title">nxrpc</div>
            <div className="fw-subtitle">
              {preview.targetName} · {presentation.statusLabel} · Synced {preview.syncedSecondsAgo}s ago
            </div>
          </div>
        </div>
        <button type="button" className="footer-btn" onClick={onPollNow}>
          ↻ Poll Now
        </button>
      </header>

      <main className="fw-main">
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

        <section className="fw-panel">
          <div className="fw-panel-head">
            <h2>Activity &amp; System Settings</h2>
          </div>
          <ActivityToggleList
            settings={settings}
            includeShowInDock
            onUpdateSettings={onUpdateSettings}
          />
        </section>

        <section className="fw-panel fw-panel-muted">
          <div className="fw-panel-head">
            <h2>Watcher Account &amp; Target Profile</h2>
            <span className="state-badge">Preview Stub</span>
          </div>
          <p className="fw-placeholder-note">
            Secondary Watcher Account sign-in, sanitized Friend Picker, live NSO polling, and Discord IPC publishing connect in the next vertical slices.
          </p>
        </section>
      </main>
    </div>
  );
}
