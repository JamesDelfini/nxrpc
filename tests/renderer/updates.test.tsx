// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { installNxrpcBridge, makeAppShellState } from './helpers/nxrpcBridge';

afterEach(() => {
  cleanup();
});

describe('Auto-Update UI (Full Window & Popover)', () => {
  it('renders Auto-Update ON by default in Full Window, allows manual checks, and shows progress/errors', async () => {
    const user = userEvent.setup();
    const { api, publish } = installNxrpcBridge(makeAppShellState('idle'));

    render(<App view="full" />);

    const autoUpdateSwitch = await screen.findByRole('switch', { name: 'Auto-Update' });
    expect(autoUpdateSwitch).toHaveAttribute('aria-checked', 'true');
    const updateSection = screen.getByTestId('update-settings-section');
    expect(updateSection).toHaveTextContent('Current version v1.3.1');
    const main = document.querySelector('main.fw-main');
    const updatePanel = main?.lastElementChild?.previousElementSibling ?? null;
    expect(updatePanel).toContainElement(updateSection);
    expect(main?.lastElementChild).toHaveTextContent(/independent, unofficial/i);

    await user.click(autoUpdateSwitch);
    expect(api.updateSettings).toHaveBeenCalledWith({ autoUpdate: false });

    await user.click(screen.getByRole('button', { name: 'Check for Updates' }));
    expect(api.checkForUpdates).toHaveBeenCalledTimes(1);

    publish(
      makeAppShellState('idle', {
        update: {
          status: 'downloading',
          currentVersion: '1.3.1',
          latestVersion: '1.4.0',
          releaseUrl: 'https://github.com/JamesDelfini/nxrpc/releases/tag/v1.4.0',
          assetName: 'nxrpc-1.4.0-macos-arm64.zip',
          assetKind: 'zip',
          downloadProgress: 60,
          lastCheckedAtMs: Date.now(),
          errorMessage: null,
          dismissedVersion: null,
          manualActionOnly: false,
        },
      }),
    );
    expect(await screen.findByRole('progressbar')).toHaveAttribute('aria-valuenow', '60');
    expect(screen.getByTestId('update-status-text')).toHaveTextContent('60%');

    publish(
      makeAppShellState('idle', {
        update: {
          status: 'error',
          currentVersion: '1.3.1',
          latestVersion: null,
          releaseUrl: null,
          assetName: null,
          assetKind: null,
          downloadProgress: null,
          lastCheckedAtMs: Date.now(),
          errorMessage: 'Network offline',
          dismissedVersion: null,
          manualActionOnly: false,
        },
      }),
    );
    expect(await screen.findByTestId('update-status-text')).toHaveTextContent('Network offline');
    expect(screen.getByRole('button', { name: 'Retry Check' })).toBeInTheDocument();
  });

  it('shows UpdateBanner actions for available and ready updates and dismisses on Later', async () => {
    const user = userEvent.setup();
    const { api, publish } = installNxrpcBridge(
      makeAppShellState('idle', {
        settings: {
          publishRpc: true,
          showSysDescription: true,
          showGithubButton: true,
          showInDock: false,
          launchAtLogin: false,
          autoUpdate: false,
        },
        update: {
          status: 'available',
          currentVersion: '1.3.1',
          latestVersion: '1.4.0',
          releaseUrl: 'https://github.com/JamesDelfini/nxrpc/releases/tag/v1.4.0',
          assetName: 'nxrpc-1.4.0-windows-x64-setup.exe',
          assetKind: 'inno-setup',
          downloadProgress: null,
          lastCheckedAtMs: Date.now(),
          errorMessage: null,
          dismissedVersion: null,
          manualActionOnly: false,
        },
      }),
    );

    render(<App view="full" />);

    const banner = await screen.findByTestId('update-banner');
    expect(banner).toHaveTextContent('v1.3.1 → v1.4.0');
    await user.click(banner.querySelector('button.fw-primary-btn')!);
    expect(api.downloadUpdate).toHaveBeenCalledTimes(1);

    publish(
      makeAppShellState('idle', {
        update: {
          status: 'ready',
          currentVersion: '1.3.1',
          latestVersion: '1.4.0',
          releaseUrl: 'https://github.com/JamesDelfini/nxrpc/releases/tag/v1.4.0',
          assetName: 'nxrpc-1.4.0-windows-x64-setup.exe',
          assetKind: 'inno-setup',
          downloadProgress: 100,
          lastCheckedAtMs: Date.now(),
          errorMessage: null,
          dismissedVersion: null,
          manualActionOnly: false,
        },
      }),
    );

    const readyBanner = await screen.findByTestId('update-banner');
    expect(readyBanner).toHaveTextContent('nxrpc v1.4.0 is ready');
    await user.click(readyBanner.querySelector('button.fw-primary-btn')!);
    expect(api.installUpdate).toHaveBeenCalledTimes(1);

    await user.click(readyBanner.querySelector('button.footer-btn')!);
    expect(api.dismissUpdate).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('update-banner')).not.toBeInTheDocument();
  });

  it('shows compact update banner in Popover without exposing the Auto-Update toggle', async () => {
    const user = userEvent.setup();
    const { api, publish } = installNxrpcBridge(
      makeAppShellState('live', {
        update: {
          status: 'available',
          currentVersion: '1.3.1',
          latestVersion: '1.4.0',
          releaseUrl: 'https://github.com/JamesDelfini/nxrpc/releases/tag/v1.4.0',
          assetName: 'nxrpc-1.4.0-macos-arm64.zip',
          assetKind: 'zip',
          downloadProgress: null,
          lastCheckedAtMs: Date.now(),
          errorMessage: null,
          dismissedVersion: null,
          manualActionOnly: false,
        },
      }),
    );

    render(<App view="popover" />);

    const availableBanner = await screen.findByTestId('popover-update-banner');
    expect(availableBanner).toHaveTextContent('Update v1.4.0 available');
    expect(screen.queryByRole('switch', { name: 'Auto-Update' })).not.toBeInTheDocument();
    await user.click(availableBanner);
    expect(api.openFullWindow).toHaveBeenCalledTimes(1);

    publish(
      makeAppShellState('live', {
        update: {
          status: 'ready',
          currentVersion: '1.3.1',
          latestVersion: '1.4.0',
          releaseUrl: 'https://github.com/JamesDelfini/nxrpc/releases/tag/v1.4.0',
          assetName: 'nxrpc-1.4.0-macos-arm64.zip',
          assetKind: 'zip',
          downloadProgress: 100,
          lastCheckedAtMs: Date.now(),
          errorMessage: null,
          dismissedVersion: null,
          manualActionOnly: false,
        },
      }),
    );

    const readyBanner = await screen.findByTestId('popover-update-banner');
    expect(readyBanner).toHaveTextContent('v1.4.0 ready · Restart & Update');
    await user.click(readyBanner);
    expect(api.installUpdate).toHaveBeenCalledTimes(1);
  });
});
