import { useEffect, useState } from 'react';
import type { ActivityToggleSettings, AppShellState, AppWindowKind } from '../shared/types';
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
    const applyShellState = (nextState: AppShellState) => {
      if (!active) return;
      setNowMs(Date.now());
      setShellState(nextState);
    };
    const unsubscribe = window.nxrpc.subscribe(applyShellState);

    void window.nxrpc.getShellState().then(applyShellState);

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

  const applyResolvedState = (nextState: AppShellState) => {
    setNowMs(Date.now());
    setShellState(nextState);
  };

  const handleUpdateSettings = (patch: Partial<ActivityToggleSettings>) => {
    void window.nxrpc.updateSettings(patch).then(applyResolvedState);
  };

  const handlePollNow = () => {
    void window.nxrpc.pollNow().then(applyResolvedState);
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
          onInstallUpdate={() => void window.nxrpc.installUpdate().then(applyResolvedState)}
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
      onOpenOAuthSystemBrowser={() => void window.nxrpc.openOAuthSystemBrowser().then(applyResolvedState)}
      onSubmitOAuthRedirectUrl={(url) => void window.nxrpc.submitOAuthRedirectUrl(url).then(applyResolvedState)}
      onRetryAuthSession={() => void window.nxrpc.retryAuthSession().then(applyResolvedState)}
      onSignOut={() => void window.nxrpc.signOut().then(applyResolvedState)}
      onSetFProviderUrl={(url) =>
        window.nxrpc.setFProviderUrl(url).then((nextState) => {
          applyResolvedState(nextState);
          return nextState;
        })
      }
      onSetNxapiAuthClientId={(clientId) =>
        void window.nxrpc.setNxapiAuthClientId(clientId).then(applyResolvedState)
      }
      onSetZncaConsentAccepted={(accepted) =>
        void window.nxrpc.setZncaConsentAccepted(accepted).then(applyResolvedState)
      }
      onSetDiscordClientId={(clientId) =>
        window.nxrpc.setDiscordClientId(clientId).then(applyResolvedState)
      }
      onCompleteOnboarding={() => void window.nxrpc.completeOnboarding().then(applyResolvedState)}
      onSetGracePeriodSec={(seconds) => void window.nxrpc.setGracePeriodSec(seconds).then(applyResolvedState)}
      onRefreshFriends={() => void window.nxrpc.refreshFriendList().then(applyResolvedState)}
      onSelectTargetProfile={(nsaId) =>
        void window.nxrpc.selectTargetProfile(nsaId).then(applyResolvedState)
      }
      onCheckForUpdates={() => void window.nxrpc.checkForUpdates().then(applyResolvedState)}
      onDownloadUpdate={() => void window.nxrpc.downloadUpdate().then(applyResolvedState)}
      onInstallUpdate={() => void window.nxrpc.installUpdate().then(applyResolvedState)}
      onDismissUpdate={() => void window.nxrpc.dismissUpdate().then(applyResolvedState)}
    />
  );
}
