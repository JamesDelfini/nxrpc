import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../../src/main/appRuntime';
import { IPC_CHANNELS } from '../../src/shared/ipc';
import { createRuntimeTestHarness, encodeCoralTestBinary, handleZncaV4TestRequest, seedAuthenticatedVault } from './helpers/runtimeHarness';

const tempDirs: string[] = [];
const activeRuntimes: AppRuntime[] = [];

afterEach(() => {
  for (const rt of activeRuntimes.splice(0)) {
    rt.quit();
  }
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Ticket 06: macOS Settings persistence, Dock/Login reconciliation & tray context menu', () => {
  it('persists Show in Dock and activity display settings and reconciles Dock visibility on startup', async () => {
    const h1 = createRuntimeTestHarness({
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    tempDirs.push(h1.dataDir);

    const rt1 = (await createAppRuntime(h1.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h1.discordTransport,
    }))!;

    expect(rt1.getState().settings.showInDock).toBe(false);
    expect(h1.dockCalls).toEqual([false]);

    const updated = await h1.invoke(IPC_CHANNELS.UPDATE_SETTINGS, {
      showInDock: true,
      showSysDescription: false,
      showGithubButton: false,
    });
    expect(updated.settings.showInDock).toBe(true);
    expect(updated.settings.showSysDescription).toBe(false);
    expect(updated.settings.showGithubButton).toBe(false);
    expect(h1.dockCalls).toEqual([false, true]);
    rt1.quit();

    // Restart on same dataDir -> reconciles Show in Dock directly on boot without hiding first
    const h2 = createRuntimeTestHarness({
      dataDir: h1.dataDir,
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    const rt2 = (await createAppRuntime(h2.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h2.discordTransport,
    }))!;

    expect(rt2.getState().settings.showInDock).toBe(true);
    expect(rt2.getState().settings.showSysDescription).toBe(false);
    expect(rt2.getState().settings.showGithubButton).toBe(false);
    expect(h2.dockCalls).toEqual([true]);

    await h2.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { showInDock: false });
    expect(h2.dockCalls).toEqual([true, false]);
    rt2.quit();

    const h3 = createRuntimeTestHarness({
      dataDir: h1.dataDir,
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    const rt3 = (await createAppRuntime(h3.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h3.discordTransport,
    }))!;
    activeRuntimes.push(rt3);

    expect(rt3.getState().settings.showInDock).toBe(false);
    expect(h3.dockCalls).toEqual([false]);
  });

  it('persists Launch at Login and reconciles login item settings on startup and toggle', async () => {
    const h1 = createRuntimeTestHarness({
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    tempDirs.push(h1.dataDir);

    const rt1 = (await createAppRuntime(h1.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h1.discordTransport,
    }))!;

    expect(rt1.getState().settings.launchAtLogin).toBe(false);
    expect(h1.loginItemCalls).toEqual([false]);

    const enabledState = await h1.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { launchAtLogin: true });
    expect(enabledState.settings.launchAtLogin).toBe(true);
    expect(h1.loginItemCalls).toEqual([false, true]);
    rt1.quit();

    // Restart reconciles launchAtLogin: true directly on boot
    const h2 = createRuntimeTestHarness({
      dataDir: h1.dataDir,
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    const rt2 = (await createAppRuntime(h2.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h2.discordTransport,
    }))!;

    expect(rt2.getState().settings.launchAtLogin).toBe(true);
    expect(h2.loginItemCalls).toEqual([true]);

    const disabledState = await h2.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { launchAtLogin: false });
    expect(disabledState.settings.launchAtLogin).toBe(false);
    expect(h2.loginItemCalls).toEqual([true, false]);
    rt2.quit();

    const h3 = createRuntimeTestHarness({
      dataDir: h1.dataDir,
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    const rt3 = (await createAppRuntime(h3.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h3.discordTransport,
    }))!;
    activeRuntimes.push(rt3);

    expect(rt3.getState().settings.launchAtLogin).toBe(false);
    expect(h3.loginItemCalls).toEqual([false]);
  });

  it('registers Windows Launch at Login with --hidden startup argument and reconciles across restart without Dock calls', async () => {
    const h1 = createRuntimeTestHarness({
      platform: 'win32',
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    tempDirs.push(h1.dataDir);

    const rt1 = (await createAppRuntime(h1.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h1.discordTransport,
    }))!;

    expect(h1.dockCalls).toEqual([]);
    expect(h1.loginItemCallDetails).toEqual([{ enabled: false, args: ['--hidden'] }]);

    const enabledState = await h1.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { launchAtLogin: true });
    expect(enabledState.settings.launchAtLogin).toBe(true);
    expect(h1.loginItemCallDetails).toEqual([
      { enabled: false, args: ['--hidden'] },
      { enabled: true, args: ['--hidden'] },
    ]);
    rt1.quit();

    const h2 = createRuntimeTestHarness({
      platform: 'win32',
      startupArgs: ['nxrpc.exe', '--hidden'],
      dataDir: h1.dataDir,
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    const rt2 = (await createAppRuntime(h2.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h2.discordTransport,
    }))!;

    expect(rt2.getState().settings.launchAtLogin).toBe(true);
    expect(rt2.getState().fullWindowVisible).toBe(false);
    expect(h2.loginItemCallDetails).toEqual([{ enabled: true, args: ['--hidden'] }]);
    expect(h2.dockCalls).toEqual([]);

    const disabledState = await h2.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { launchAtLogin: false });
    expect(disabledState.settings.launchAtLogin).toBe(false);
    expect(h2.loginItemCallDetails).toEqual([
      { enabled: true, args: ['--hidden'] },
      { enabled: false, args: ['--hidden'] },
    ]);
    activeRuntimes.push(rt2);
  });

  it('opens dynamic native tray context menu with Open Full Window, Pause / Resume RPC, Poll Now, and Quit', async () => {
    let currentGameName = 'Mario Kart World';
    let currentShopUri = 'https://ec.nintendo.com/title_detail/mkw';

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const zncaRes = handleZncaV4TestRequest(url, init);
      if (zncaRes) return zncaRes;
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v4/Friend/List') {
        return encodeCoralTestBinary({
          status: 0,
          result: {
            friends: [
              {
                nsaId: 'nsa-target',
                name: 'Alex Switch',
                imageUri: null,
                presence: {
                  state: 'PLAYING',
                  updatedAt: 1_700_000_000,
                  logoutAt: 0,
                  platform: 2,
                  game: {
                    name: currentGameName,
                    shopUri: currentShopUri,
                    sysDescription: 'Online',
                    totalPlayTime: 9000,
                    firstPlayedAt: 1_600_000_000,
                  },
                },
              },
            ],
          },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const h = createRuntimeTestHarness({
      fetchImpl: mockFetch,
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    tempDirs.push(h.dataDir);
    seedAuthenticatedVault(h.dataDir, {
      targetNsaId: 'nsa-target',
      discordSwitchClientId: '111111111111111111',
    });

    const rt = (await createAppRuntime(h.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h.dataDir,
      fetch: mockFetch,
      discordTransport: h.discordTransport,
    }))!;
    activeRuntimes.push(rt);

    expect(rt.getState().preview.mode).toBe('live');
    expect(rt.getState().preview.gameName).toBe('Mario Kart World');

    const tray = h.createdTrays[0]!;
    const fullWindow = h.createdWindows.find((w) => w.options.kind === 'full')!.win;

    // Right-click while live -> shows Pause RPC
    tray.triggerRightClick();
    expect(tray.poppedMenus).toHaveLength(1);
    const menu1 = tray.poppedMenus[0]!;
    expect(menu1.map((item) => ('label' in item ? item.label : '---'))).toEqual([
      'Open Full Window',
      'Pause RPC',
      'Poll Now',
      '---',
      'Quit',
    ]);

    const pauseItem = menu1[1]!;
    if ('click' in pauseItem) pauseItem.click();
    await vi.waitFor(() => {
      expect(rt.getState().settings.publishRpc).toBe(false);
    });
    expect(rt.getState().preview.mode).toBe('paused');
    expect(h.discordEvents.at(-1)).toEqual({ type: 'clear' });

    // Right-click while paused -> label switches dynamically to Resume RPC
    tray.triggerRightClick();
    expect(tray.poppedMenus).toHaveLength(2);
    const menu2 = tray.poppedMenus[1]!;
    expect(menu2.map((item) => ('label' in item ? item.label : '---'))).toEqual([
      'Open Full Window',
      'Resume RPC',
      'Poll Now',
      '---',
      'Quit',
    ]);

    const resumeItem = menu2[1]!;
    if ('click' in resumeItem) resumeItem.click();
    await vi.waitFor(() => {
      expect(rt.getState().settings.publishRpc).toBe(true);
    });
    expect(rt.getState().preview.mode).toBe('live');
    expect(h.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({ details: 'Mario Kart World' }),
    });

    // Click Poll Now from tray menu -> polls NSO and updates Discord activity
    currentGameName = 'Splatoon 3';
    currentShopUri = 'https://ec.nintendo.com/title_detail/splat3';
    const pollItem = menu2[2]!;
    if ('click' in pollItem) pollItem.click();
    await vi.waitFor(() => {
      expect(rt.getState().preview.gameName).toBe('Splatoon 3');
    });
    expect(h.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({ details: 'Splatoon 3' }),
    });

    // Click Open Full Window and Quit from tray menu
    const openItem = menu2[0]!;
    if ('click' in openItem) openItem.click();
    expect(fullWindow.isVisible()).toBe(true);

    const quitItem = menu2[4]!;
    if ('click' in quitItem) quitItem.click();
    expect(h.getQuitCount()).toBe(1);
  });

  it('persists all 5 Full Window Settings together without clobbering across restart', async () => {
    const h1 = createRuntimeTestHarness({
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    tempDirs.push(h1.dataDir);

    const rt1 = (await createAppRuntime(h1.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h1.discordTransport,
    }))!;

    await h1.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { showInDock: true, launchAtLogin: true });
    await h1.invoke(IPC_CHANNELS.SET_GRACE_PERIOD, 240);
    await h1.invoke(IPC_CHANNELS.SET_F_PROVIDER_URL, 'https://custom-znca.example/api/znca/f');
    await h1.invoke(IPC_CHANNELS.SET_DISCORD_SWITCH_CLIENT_ID, '555666777888999000');
    await h1.invoke(IPC_CHANNELS.SET_DISCORD_SWITCH2_CLIENT_ID, '666777888999000111');
    rt1.quit();

    const h2 = createRuntimeTestHarness({
      dataDir: h1.dataDir,
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    const rt2 = (await createAppRuntime(h2.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: h1.dataDir,
      discordTransport: h2.discordTransport,
    }))!;
    activeRuntimes.push(rt2);

    const restored = rt2.getState();
    expect(restored.settings.showInDock).toBe(true);
    expect(restored.settings.launchAtLogin).toBe(true);
    expect(restored.gracePeriodSec).toBe(240);
    expect(restored.fProviderCustomUrl).toBe('https://custom-znca.example/api/znca/f');
    expect(restored.discordSwitchClientId).toBe('555666777888999000');
    expect(restored.discordSwitch2ClientId).toBe('666777888999000111');
    expect(h2.dockCalls).toEqual([true]);
    expect(h2.loginItemCalls).toEqual([true]);
  });
});
