import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../../src/main/appRuntime';
import { IPC_CHANNELS } from '../../src/shared/ipc';
import type { AppShellState } from '../../src/shared/types';
import { createRuntimeTestHarness, encodeCoralTestBinary, handleZncaV4TestRequest, seedAuthenticatedVault } from './helpers/runtimeHarness';

const createdTempDirs: string[] = [];
const activeRuntimes: AppRuntime[] = [];

afterEach(() => {
  for (const rt of activeRuntimes.splice(0)) {
    rt.quit();
  }
  vi.useRealTimers();
  for (const dir of createdTempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('createAppRuntime', () => {
  it('quits immediately without creating tray or windows when single-instance lock fails', async () => {
    const harness = createRuntimeTestHarness({ singleInstanceLock: false });
    createdTempDirs.push(harness.dataDir);

    const runtime = await createAppRuntime(harness.host, { preloadPath: '/app/preload.cjs' });

    expect(runtime).toBeNull();
    expect(harness.getQuitCount()).toBe(1);
    expect(harness.createdWindows).toHaveLength(0);
    expect(harness.createdTrays).toHaveLength(0);
  });

  it('boots unauthenticated / unselected launches cleanly into idle without Preview Mode Stub IPC or fake game data', async () => {
    const harness = createRuntimeTestHarness();
    createdTempDirs.push(harness.dataDir);

    const runtime = (await createAppRuntime(harness.host, { preloadPath: '/app/preload.cjs' }))!;
    activeRuntimes.push(runtime);

    const initial = runtime.getState();
    expect(initial.auth.status).toBe('unauthenticated');
    expect(initial.preview).toEqual({
      mode: 'idle',
      targetName: 'Target Profile',
      platform: null,
      gameName: null,
      sysDescription: null,
      imageUri: null,
      startedAtEpochMs: null,
      graceRemainingSec: null,
      graceExpiresAtEpochMs: null,
      syncedSecondsAgo: 0,
      syncedAtEpochMs: null,
      outgoingDiscordPayload: null,
    });
    expect(harness.ipcHandlers.has('nxrpc:set-preview-stub-mode')).toBe(false);
    expect(Object.values(IPC_CHANNELS)).not.toContain('nxrpc:set-preview-stub-mode');
    expect(harness.ipcHandlers.has('nxrpc:start-oauth-window')).toBe(false);
    expect(Object.values(IPC_CHANNELS)).not.toContain('nxrpc:start-oauth-window');
  });

  it('hides Dock by default, opens Full Window on unauthenticated macOS boot, and re-focuses on second-instance launch', async () => {
    const harness = createRuntimeTestHarness({ singleInstanceLock: true });
    createdTempDirs.push(harness.dataDir);

    const runtime = (await createAppRuntime(harness.host, { preloadPath: '/app/preload.cjs' }))!;
    activeRuntimes.push(runtime);

    expect(harness.dockCalls).toEqual([false]);
    expect(harness.createdTrays).toHaveLength(1);

    const fullEntry = harness.createdWindows.find((w) => w.options.kind === 'full');
    const popoverEntry = harness.createdWindows.find((w) => w.options.kind === 'popover');
    expect(fullEntry).toBeDefined();
    expect(popoverEntry).toBeDefined();
    expect(fullEntry!.win.isVisible()).toBe(true);
    expect(fullEntry!.win.focusedCount).toBe(1);
    expect(runtime.getState().fullWindowVisible).toBe(true);
    expect(popoverEntry!.win.isVisible()).toBe(false);

    // Closing Full Window hides to menu bar; second-instance launch re-shows and focuses it
    fullEntry!.win.close();
    expect(fullEntry!.win.isVisible()).toBe(false);

    harness.triggerSecondInstance();

    expect(fullEntry!.win.isVisible()).toBe(true);
    expect(fullEntry!.win.focusedCount).toBe(2);
    expect(fullEntry!.options.titleBarStyle).toBe('hiddenInset');
    expect(fullEntry!.options.titleBarOverlay).toBeUndefined();
    expect(fullEntry!.options.autoHideMenuBar).toBeUndefined();
    expect(fullEntry!.options.width).toBe(780);
    expect(fullEntry!.options.height).toBe(640);
    expect(fullEntry!.options.minWidth).toBe(640);
    expect(fullEntry!.options.minHeight).toBe(500);
    expect(runtime.getState().platform).toBe('darwin');
  });

  it('keeps windows hidden on boot on macOS when already authenticated and focuses Full Window on second-instance launch', async () => {
    const harness = createRuntimeTestHarness({ singleInstanceLock: true });
    createdTempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir);

    const runtime = (await createAppRuntime(harness.host, { preloadPath: '/app/preload.cjs' }))!;
    activeRuntimes.push(runtime);

    const fullEntry = harness.createdWindows.find((w) => w.options.kind === 'full')!;
    const popoverEntry = harness.createdWindows.find((w) => w.options.kind === 'popover')!;
    expect(runtime.getState().auth.status).toBe('authenticated');
    expect(fullEntry.win.isVisible()).toBe(false);
    expect(fullEntry.win.focusedCount).toBe(0);
    expect(runtime.getState().fullWindowVisible).toBe(false);
    expect(popoverEntry.win.isVisible()).toBe(false);

    harness.triggerSecondInstance();

    expect(fullEntry.win.isVisible()).toBe(true);
    expect(fullEntry.win.focusedCount).toBe(1);
  });

  it('opens and focuses Full Window on normal Windows launch with dark titleBarOverlay and disabled menu bar', async () => {
    const harness = createRuntimeTestHarness({
      platform: 'win32',
      startupArgs: ['C:\\Users\\player\\AppData\\Local\\Programs\\nxrpc\\nxrpc.exe'],
    });
    createdTempDirs.push(harness.dataDir);

    const runtime = (await createAppRuntime(harness.host, { preloadPath: '/app/preload.cjs' }))!;
    activeRuntimes.push(runtime);

    const fullEntry = harness.createdWindows.find((w) => w.options.kind === 'full')!;
    const popoverEntry = harness.createdWindows.find((w) => w.options.kind === 'popover')!;

    expect(runtime.getState().platform).toBe('win32');
    expect(runtime.getState().fullWindowVisible).toBe(true);
    expect(fullEntry.win.isVisible()).toBe(true);
    expect(fullEntry.win.focusedCount).toBe(1);
    expect(popoverEntry.win.isVisible()).toBe(false);
    expect(fullEntry.options.titleBarStyle).toBe('hidden');
    expect(fullEntry.options.titleBarOverlay).toEqual({
      color: '#191c25',
      symbolColor: '#f2f4f8',
      height: 40,
    });
    expect(fullEntry.options.autoHideMenuBar).toBe(true);
    expect(fullEntry.options.width).toBe(780);
    expect(fullEntry.options.height).toBe(640);
    expect(fullEntry.options.minWidth).toBe(640);
    expect(fullEntry.options.minHeight).toBe(500);
    expect(harness.dockCalls).toEqual([]);
  });

  it('starts minimized to tray on Windows when launched with --hidden and keeps polling and Discord IPC active after closing Full Window until Quit', async () => {
    let currentGameName = 'Mario Kart World';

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
                  platform: 'Switch 2',
                  game: {
                    name: currentGameName,
                    imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
                    shopUri: 'https://ec.nintendo.com/title_detail/mkw',
                    sysDescription: 'Online',
                    totalPlayTime: 1200,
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

    const harness = createRuntimeTestHarness({
      platform: 'win32',
      startupArgs: ['C:\\Users\\player\\AppData\\Local\\Programs\\nxrpc\\nxrpc.exe', '--hidden'],
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
      fetchImpl: mockFetch,
    });
    createdTempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir, {
      targetNsaId: 'nsa-target',
      discordClientId: '111111111111111111',
    });

    const runtime = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;

    const fullEntry = harness.createdWindows.find((w) => w.options.kind === 'full')!;
    expect(fullEntry.win.isVisible()).toBe(false);
    expect(fullEntry.win.focusedCount).toBe(0);
    expect(runtime.getState().fullWindowVisible).toBe(false);
    expect(runtime.getState().preview.mode).toBe('live');

    // Open Full Window (e.g. second-instance launch) then close it -> hides to tray without quitting
    harness.triggerSecondInstance();
    expect(fullEntry.win.isVisible()).toBe(true);
    fullEntry.win.close();
    expect(fullEntry.win.isDestroyed()).toBe(false);
    expect(fullEntry.win.isVisible()).toBe(false);
    expect(harness.getQuitCount()).toBe(0);

    harness.triggerWindowAllClosed();
    expect(harness.getQuitCount()).toBe(0);

    // Polling and Discord IPC continue running while hidden in tray
    currentGameName = 'Splatoon 3';
    const polled = await harness.invoke<AppShellState>(IPC_CHANNELS.POLL_NOW);
    expect(polled.preview.gameName).toBe('Splatoon 3');
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({ details: 'Splatoon 3' }),
    });

    // Explicit Quit disconnects Discord IPC, destroys tray and windows, and exits
    const disconnectsBeforeQuit = harness.disconnectCalls.length;
    runtime.quit();
    expect(harness.disconnectCalls.length).toBeGreaterThan(disconnectsBeforeQuit);
    expect(harness.discordTransport.isConnected()).toBe(false);
    expect(harness.createdTrays[0]!.destroyed).toBe(true);
    expect(fullEntry.win.isDestroyed()).toBe(true);
    expect(harness.getQuitCount()).toBe(1);
  });

  it('enforces sandbox, contextIsolation, and nodeIntegration:false on every BrowserWindow', async () => {
    const harness = createRuntimeTestHarness();
    createdTempDirs.push(harness.dataDir);

    const runtime = (await createAppRuntime(harness.host, { preloadPath: '/app/preload.cjs' }))!;
    activeRuntimes.push(runtime);

    expect(harness.createdWindows).toHaveLength(2);
    for (const { options } of harness.createdWindows) {
      expect(options.webPreferences).toEqual({
        preload: '/app/preload.cjs',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      });
    }
  });

  it('hides Full Window to tray on close without quitting, and cleans up on explicit quit', async () => {
    const harness = createRuntimeTestHarness();
    createdTempDirs.push(harness.dataDir);
    const runtime = await createAppRuntime(harness.host, { preloadPath: '/app/preload.cjs' });
    const fullEntry = harness.createdWindows.find((w) => w.options.kind === 'full')!;

    runtime!.openFullWindow();
    expect(fullEntry.win.isVisible()).toBe(true);

    fullEntry.win.close();
    expect(fullEntry.win.isDestroyed()).toBe(false);
    expect(fullEntry.win.isVisible()).toBe(false);
    expect(harness.getQuitCount()).toBe(0);

    harness.triggerWindowAllClosed();
    expect(harness.getQuitCount()).toBe(0);

    runtime!.quit();
    expect(harness.createdTrays[0]!.destroyed).toBe(true);
    expect(fullEntry.win.isDestroyed()).toBe(true);
    expect(harness.getQuitCount()).toBe(1);
  });

  it('registers a monochrome PNG template tray icon and toggles anchored popover + context menu', async () => {
    const harness = createRuntimeTestHarness();
    createdTempDirs.push(harness.dataDir);
    const runtime = (await createAppRuntime(harness.host, { preloadPath: '/app/preload.cjs' }))!;
    activeRuntimes.push(runtime);

    expect(harness.createdImages).toHaveLength(1);
    const img = harness.createdImages[0]!;
    expect(img.isTemplate).toBe(true);
    expect(img.representations.map((r) => [r.width, r.height, r.scaleFactor])).toEqual([
      [18, 18, 1],
      [36, 36, 2],
    ]);
    for (const rep of img.representations) {
      expect(rep.pngBuffer.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }

    const tray = harness.createdTrays[0]!;
    const popoverEntry = harness.createdWindows.find((w) => w.options.kind === 'popover')!;
    const fullEntry = harness.createdWindows.find((w) => w.options.kind === 'full')!;

    tray.triggerClick();
    expect(popoverEntry.win.isVisible()).toBe(true);
    expect(popoverEntry.win.focusedCount).toBe(1);
    const bounds = popoverEntry.win.getBounds();
    // Tray center x = 1120 + 28/2 = 1134; popover width 344 -> x = 1134 - 172 = 962, clamped in [8..1432-344]
    expect(bounds.x).toBe(962);
    expect(bounds.y).toBe(26);

    tray.triggerClick();
    expect(popoverEntry.win.isVisible()).toBe(false);

    tray.triggerClick();
    expect(popoverEntry.win.isVisible()).toBe(true);
    popoverEntry.win.triggerBlur();
    expect(popoverEntry.win.isVisible()).toBe(false);

    tray.triggerRightClick();
    expect(tray.poppedMenus).toHaveLength(1);
    const menuLabels = tray.poppedMenus[0]!.map((item) => ('label' in item ? item.label : '---'));
    expect(menuLabels).toEqual(['Open Full Window', 'Pause RPC', 'Poll Now', 'Check for Updates', '---', 'Quit']);
    const openItem = tray.poppedMenus[0]![0]!;
    if ('click' in openItem) openItem.click();
    expect(fullEntry.win.isVisible()).toBe(true);
  });

  it('registers IPC handlers, drives real transitions across all 5 PreviewModes, updates Dock/RPC settings, and strips totalPlayTime and firstPlayedAt', async () => {
    vi.useFakeTimers();
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    let currentPresence: Record<string, unknown> = {
      state: 'PLAYING',
      updatedAt: 1700000000,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {
        name: 'Mario Kart World',
        imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        shopUri: 'https://ec.nintendo.com/title_detail/mkw',
        sysDescription: 'Online Knockout Tour · 24 Players',
        totalPlayTime: 4800,
        firstPlayedAt: 1_600_000_000,
      },
    };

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
                presence: currentPresence,
              },
            ],
          },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createRuntimeTestHarness({
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
      fetchImpl: mockFetch,
    });
    createdTempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir, {
      targetNsaId: 'nsa-target',
      discordClientId: '111111111111111111',
    });

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    });

    const initial = await harness.invoke<AppShellState>(IPC_CHANNELS.GET_SHELL_STATE);
    expect(initial.preview.mode).toBe('live');
    expect(initial.preview.gameName).toBe('Mario Kart World');
    expect(initial.preview.outgoingDiscordPayload).toEqual({
      type: 0,
      status_display_type: 2,
      details: 'Mario Kart World',
      state: 'Online Knockout Tour · 24 Players',
      timestamps: { start: Math.floor(t0 / 1000) },
      assets: {
        large_image: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        large_text: 'Mario Kart World',
      },
      buttons: [{ label: 'Get nxrpc', url: 'https://github.com/JamesDelfini/nxrpc' }],
    });
    expect(JSON.stringify(initial)).not.toContain('totalPlayTime');
    expect(JSON.stringify(initial)).not.toContain('firstPlayedAt');

    const paused = await harness.invoke<AppShellState>(IPC_CHANNELS.UPDATE_SETTINGS, {
      publishRpc: false,
      showInDock: true,
    });
    expect(paused.preview.mode).toBe('paused');
    expect(paused.preview.outgoingDiscordPayload).toBeNull();
    expect(harness.dockCalls).toEqual([false, true]);

    const fullEntry = harness.createdWindows.find((w) => w.options.kind === 'full')!;
    expect(fullEntry.win.sentMessages.at(-1)).toEqual({
      channel: IPC_CHANNELS.SHELL_STATE_CHANGED,
      payload: paused,
    });

    const resumed = await harness.invoke<AppShellState>(IPC_CHANNELS.UPDATE_SETTINGS, {
      publishRpc: true,
      showSysDescription: false,
      showGithubButton: false,
    });
    expect(resumed.preview.mode).toBe('live');
    expect(resumed.preview.outgoingDiscordPayload).toEqual({
      type: 0,
      status_display_type: 2,
      details: 'Mario Kart World',
      timestamps: { start: Math.floor(t0 / 1000) },
      assets: {
        large_image: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        large_text: 'Mario Kart World',
      },
    });

    // Discord disconnects unexpectedly -> discord_offline
    harness.simulateUnexpectedDisconnect();
    const offline = await harness.invoke<AppShellState>(IPC_CHANNELS.GET_SHELL_STATE);
    expect(offline.preview.mode).toBe('discord_offline');
    expect(offline.preview.outgoingDiscordPayload).toEqual({
      queuedForDiscordReconnect: {
        type: 0,
        status_display_type: 2,
        details: 'Mario Kart World',
        timestamps: { start: Math.floor(t0 / 1000) },
        assets: {
          large_image: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
          large_text: 'Mario Kart World',
        },
      },
    });

    // Discord reconnects -> live again, then Target Profile stops playing -> Grace Period -> expires to idle
    harness.setDiscordOnline(true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await harness.invoke<AppShellState>(IPC_CHANNELS.GET_SHELL_STATE)).preview.mode).toBe('live');

    currentPresence = { state: 'ONLINE', updatedAt: 1700000015, logoutAt: 0, platform: 'Switch 2', game: {} };
    const graced = await harness.invoke<AppShellState>(IPC_CHANNELS.POLL_NOW);
    expect(graced.preview.mode).toBe('grace');
    expect(graced.preview.syncedSecondsAgo).toBe(0);

    await vi.advanceTimersByTimeAsync(180_000);
    const idled = await harness.invoke<AppShellState>(IPC_CHANNELS.GET_SHELL_STATE);
    expect(idled.preview.mode).toBe('idle');

    harness.createdTrays[0]!.triggerClick();
    const popoverEntry = harness.createdWindows.find((w) => w.options.kind === 'popover')!;
    expect(popoverEntry.win.isVisible()).toBe(true);
    await harness.invoke(IPC_CHANNELS.HIDE_POPOVER);
    expect(popoverEntry.win.isVisible()).toBe(false);

    await harness.invoke(IPC_CHANNELS.OPEN_FULL_WINDOW);
    expect(fullEntry.win.isVisible()).toBe(true);

    await harness.invoke(IPC_CHANNELS.QUIT_APP);
    expect(harness.getQuitCount()).toBe(1);
  });

  it('starts fresh boots with onboardingCompleted: false, completes and broadcasts via IPC, and persists across restart', async () => {
    const h1 = createRuntimeTestHarness();
    createdTempDirs.push(h1.dataDir);

    const rt1 = (await createAppRuntime(h1.host, { preloadPath: '/app/preload.cjs' }))!;
    expect(rt1.getState().onboardingCompleted).toBe(false);

    const completed = await h1.invoke<AppShellState>(IPC_CHANNELS.COMPLETE_ONBOARDING);
    expect(completed.onboardingCompleted).toBe(true);
    expect(rt1.getState().onboardingCompleted).toBe(true);

    const fullEntry = h1.createdWindows.find((w) => w.options.kind === 'full')!;
    const popoverEntry = h1.createdWindows.find((w) => w.options.kind === 'popover')!;
    expect(fullEntry.win.sentMessages.at(-1)).toEqual({
      channel: IPC_CHANNELS.SHELL_STATE_CHANGED,
      payload: expect.objectContaining({ onboardingCompleted: true }),
    });
    expect(popoverEntry.win.sentMessages.at(-1)).toEqual({
      channel: IPC_CHANNELS.SHELL_STATE_CHANGED,
      payload: expect.objectContaining({ onboardingCompleted: true }),
    });

    // Idempotent second call
    const completedAgain = await h1.invoke<AppShellState>(IPC_CHANNELS.COMPLETE_ONBOARDING);
    expect(completedAgain.onboardingCompleted).toBe(true);
    rt1.quit();

    // Persists across restart on the same dataDir
    const h2 = createRuntimeTestHarness({ dataDir: h1.dataDir });
    const rt2 = (await createAppRuntime(h2.host, { preloadPath: '/app/preload.cjs' }))!;
    activeRuntimes.push(rt2);
    expect(rt2.getState().onboardingCompleted).toBe(true);
  });

  it('auto-migrates v1.2.0 users on boot when restoring an authenticated Auth Session, saved targetNsaId, or saved discordClientId', async () => {
    // (a) Restored authenticated Auth Session without onboardingCompleted, targetNsaId, or discordClientId
    const hAuth = createRuntimeTestHarness();
    createdTempDirs.push(hAuth.dataDir);
    seedAuthenticatedVault(hAuth.dataDir);

    const rtAuth = (await createAppRuntime(hAuth.host, { preloadPath: '/app/preload.cjs' }))!;
    activeRuntimes.push(rtAuth);
    expect(rtAuth.getState().auth.status).toBe('authenticated');
    expect(rtAuth.getState().onboardingCompleted).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(path.join(hAuth.dataDir, 'settings.json'), 'utf8')),
    ).toMatchObject({ onboardingCompleted: true });

    // (b) Saved targetNsaId without authenticated Auth Session
    const hTarget = createRuntimeTestHarness();
    createdTempDirs.push(hTarget.dataDir);
    fs.writeFileSync(
      path.join(hTarget.dataDir, 'settings.json'),
      JSON.stringify({ fProviderCustomUrl: null, targetNsaId: 'nsa-existing' }, null, 2),
      'utf8',
    );

    const rtTarget = (await createAppRuntime(hTarget.host, { preloadPath: '/app/preload.cjs' }))!;
    activeRuntimes.push(rtTarget);
    expect(rtTarget.getState().auth.status).toBe('unauthenticated');
    expect(rtTarget.getState().onboardingCompleted).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(path.join(hTarget.dataDir, 'settings.json'), 'utf8')),
    ).toMatchObject({ onboardingCompleted: true, targetNsaId: 'nsa-existing' });

    // (c) Saved discordClientId without authenticated Auth Session or targetNsaId
    const hDiscord = createRuntimeTestHarness();
    createdTempDirs.push(hDiscord.dataDir);
    fs.writeFileSync(
      path.join(hDiscord.dataDir, 'settings.json'),
      JSON.stringify(
        { fProviderCustomUrl: null, targetNsaId: null, discordClientId: '123456789012345678' },
        null,
        2,
      ),
      'utf8',
    );

    const rtDiscord = (await createAppRuntime(hDiscord.host, { preloadPath: '/app/preload.cjs' }))!;
    activeRuntimes.push(rtDiscord);
    expect(rtDiscord.getState().auth.status).toBe('unauthenticated');
    expect(rtDiscord.getState().onboardingCompleted).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(path.join(hDiscord.dataDir, 'settings.json'), 'utf8')),
    ).toMatchObject({ onboardingCompleted: true, discordClientId: '123456789012345678' });

    // (d) Partial Step 1 setup without Auth Session, targetNsaId, or discordClientId does NOT auto-migrate
    const hPartial = createRuntimeTestHarness();
    createdTempDirs.push(hPartial.dataDir);
    fs.writeFileSync(
      path.join(hPartial.dataDir, 'settings.json'),
      JSON.stringify(
        {
          fProviderCustomUrl: null,
          targetNsaId: null,
          zncaConsentAccepted: true,
          nxapiAuthClientId: 'partial-step1-client',
        },
        null,
        2,
      ),
      'utf8',
    );

    const rtPartial = (await createAppRuntime(hPartial.host, { preloadPath: '/app/preload.cjs' }))!;
    activeRuntimes.push(rtPartial);
    expect(rtPartial.getState().onboardingCompleted).toBe(false);
    expect(
      JSON.parse(fs.readFileSync(path.join(hPartial.dataDir, 'settings.json'), 'utf8')),
    ).not.toHaveProperty('onboardingCompleted');
  });
});
