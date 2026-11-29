import { useEffect, useState } from 'react';
import type { ActivityToggleSettings, AppShellState, AppWindowKind, PreviewMode } from '../shared/types';
import { FullWindowView } from './FullWindowView';
import { PopoverView } from './PopoverView';

interface AppProps {
  view?: AppWindowKind;
}

export function resolveWindowView(explicitView?: AppWindowKind): AppWindowKind {
  if (explicitView) return explicitView;
  const param = new URLSearchParams(window.location.search).get('view');
  return param === 'popover' ? 'popover' : 'full';
}

export function App({ view }: AppProps) {
  const windowView = resolveWindowView(view);
  const [shellState, setShellState] = useState<AppShellState | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let active = true;
    const unsubscribe = window.nxrpc.subscribe((nextState) => {
      if (active) setShellState(nextState);
    });

    void window.nxrpc.getShellState().then((initialState) => {
      if (active) setShellState(initialState);
    });

    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    return () => {
      active = false;
      unsubscribe();
      window.clearInterval(timer);
    };
  }, []);

  if (!shellState) {
    return <div className="shell-loading">Loading nxrpc…</div>;
  }

  const handleUpdateSettings = (patch: Partial<ActivityToggleSettings>) => {
    void window.nxrpc.updateSettings(patch).then(setShellState);
  };

  const handlePollNow = () => {
    void window.nxrpc.pollNow().then(setShellState);
  };

  const handleSelectStubMode = (mode: PreviewMode) => {
    void window.nxrpc.setPreviewStubMode(mode).then(setShellState);
  };

  if (windowView === 'popover') {
    return (
      <div className="popover-root">
        <PopoverView
          shellState={shellState}
          nowMs={nowMs}
          onUpdateSettings={handleUpdateSettings}
          onPollNow={handlePollNow}
          onOpenFullWindow={() => void window.nxrpc.openFullWindow()}
          onHidePopover={() => void window.nxrpc.hidePopover()}
          onQuit={() => void window.nxrpc.quit()}
        />
      </div>
    );
  }

  return (
    <FullWindowView
      shellState={shellState}
      nowMs={nowMs}
      onUpdateSettings={handleUpdateSettings}
      onPollNow={handlePollNow}
      onSelectStubMode={handleSelectStubMode}
      onStartOAuthWindow={() => void window.nxrpc.startOAuthWindow().then(setShellState)}
      onOpenOAuthSystemBrowser={() => void window.nxrpc.openOAuthSystemBrowser().then(setShellState)}
      onSubmitOAuthRedirectUrl={(url) => void window.nxrpc.submitOAuthRedirectUrl(url).then(setShellState)}
      onRetryAuthSession={() => void window.nxrpc.retryAuthSession().then(setShellState)}
      onSignOut={() => void window.nxrpc.signOut().then(setShellState)}
      onSetFProviderUrl={(url) => void window.nxrpc.setFProviderUrl(url).then(setShellState)}
      onRefreshFriends={() => void window.nxrpc.refreshFriendList().then(setShellState)}
      onSelectTargetProfile={(nsaId) =>
        void window.nxrpc.selectTargetProfile(nsaId).then(setShellState)
      }
    />
  );
}
