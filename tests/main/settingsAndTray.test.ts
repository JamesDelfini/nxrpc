import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../../src/main/appRuntime';
import { SettingsStore } from '../../src/main/settingsStore';
import { resolveWindowsTaskbarDarkTheme } from '../../src/main/windowsTheme';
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

function decodeOpaquePngRgbSamples(pngBuffer: Buffer): Array<[number, number, number]> {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(pngBuffer.subarray(0, 8)).toEqual(signature);
  let offset = 8;
  let width = 0;
  let height = 0;
  const idatChunks: Buffer[] = [];
  while (offset + 8 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = pngBuffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * 4 + 1;
  const samples: Array<[number, number, number]> = [];
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      const alpha = raw[px + 3]!;
      if (alpha >= 200) {
        samples.push([raw[px]!, raw[px + 1]!, raw[px + 2]!]);
      }
    }
  }
  return samples;
}

describe('Ticket 02: Windows tray icon, taskbar-aware popover, double-click & live status tooltip', () => {
  it('renders non-template light/dark Switch tray icons on Windows that update on OS theme changes while preserving macOS template images', async () => {
    const winHarness = createRuntimeTestHarness({
      platform: 'win32',
      darkTheme: true,
    });
    tempDirs.push(winHarness.dataDir);

    const winRuntime = (await createAppRuntime(winHarness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: winHarness.dataDir,
    }))!;

    const winTray = winHarness.createdTrays[0]!;
    expect(winTray.currentImage.isTemplate).toBe(false);
    expect(
      winTray.currentImage.representations.map((r) => [r.width, r.height, r.scaleFactor]),
    ).toEqual([
      [16, 16, 1],
      [24, 24, 1.5],
      [32, 32, 2],
    ]);

    const darkTaskbarPixels = decodeOpaquePngRgbSamples(winTray.currentImage.representations[0]!.pngBuffer);
    expect(darkTaskbarPixels.length).toBeGreaterThan(20);
    for (const [r, g, b] of darkTaskbarPixels) {
      expect(r).toBeGreaterThanOrEqual(240);
      expect(g).toBeGreaterThanOrEqual(240);
      expect(b).toBeGreaterThanOrEqual(240);
    }

    // Switch Windows OS theme to light -> tray swaps to dark monochrome Switch silhouette
    winHarness.setDarkTheme(false);
    expect(winTray.imageHistory).toHaveLength(2);
    expect(winTray.currentImage.isTemplate).toBe(false);
    const lightTaskbarPixels = decodeOpaquePngRgbSamples(winTray.currentImage.representations[0]!.pngBuffer);
    expect(lightTaskbarPixels.length).toBeGreaterThan(20);
    for (const [r, g, b] of lightTaskbarPixels) {
      expect(r).toBeLessThanOrEqual(40);
      expect(g).toBeLessThanOrEqual(40);
      expect(b).toBeLessThanOrEqual(40);
    }

    // Switch Windows OS theme back to dark -> swaps back to light stroke
    winHarness.setDarkTheme(true);
    expect(winTray.imageHistory).toHaveLength(3);
    const darkAgainPixels = decodeOpaquePngRgbSamples(winTray.currentImage.representations[0]!.pngBuffer);
    expect(darkAgainPixels[0]![0]).toBeGreaterThanOrEqual(240);

    // After quit, theme updates do not touch destroyed tray
    winRuntime.quit();
    winHarness.setDarkTheme(false);
    expect(winTray.imageHistory).toHaveLength(3);

    // macOS keeps pure-black 1x/2x monochrome template images unaffected by OS theme events
    const macHarness = createRuntimeTestHarness({
      platform: 'darwin',
      darkTheme: true,
    });
    tempDirs.push(macHarness.dataDir);
    const macRuntime = (await createAppRuntime(macHarness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: macHarness.dataDir,
    }))!;
    activeRuntimes.push(macRuntime);

    const macTray = macHarness.createdTrays[0]!;
    expect(macTray.currentImage.isTemplate).toBe(true);
    expect(
      macTray.currentImage.representations.map((r) => [r.width, r.height, r.scaleFactor]),
    ).toEqual([
      [18, 18, 1],
      [36, 36, 2],
    ]);
    const macPixels = decodeOpaquePngRgbSamples(macTray.currentImage.representations[0]!.pngBuffer);
    expect(macPixels.length).toBeGreaterThan(20);
    for (const [r, g, b] of macPixels) {
      expect([r, g, b]).toEqual([0, 0, 0]);
    }
    macHarness.setDarkTheme(false);
    expect(macTray.imageHistory).toHaveLength(1);
  });

  it('resolves Windows 11 Custom-theme taskbar mode from SystemUsesLightTheme with safe fallback to nativeTheme', () => {
    const queriedKeys: Array<{ key: string; valueName: string }> = [];

    // Windows 11 Custom theme: dark taskbar (SystemUsesLightTheme = 0x0) + light apps (fallbackDarkTheme = false) -> dark taskbar
    expect(
      resolveWindowsTaskbarDarkTheme({
        platform: 'win32',
        fallbackDarkTheme: false,
        queryRegistry: (key, valueName) => {
          queriedKeys.push({ key, valueName });
          return [
            '',
            'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
            '    SystemUsesLightTheme    REG_DWORD    0x0',
            '',
          ].join('\r\n');
        },
      }),
    ).toBe(true);
    expect(queriedKeys).toEqual([
      {
        key: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
        valueName: 'SystemUsesLightTheme',
      },
    ]);

    // Light taskbar (SystemUsesLightTheme = 0x1) + dark apps (fallbackDarkTheme = true) -> light taskbar
    expect(
      resolveWindowsTaskbarDarkTheme({
        platform: 'win32',
        fallbackDarkTheme: true,
        queryRegistry: () =>
          'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\r\n' +
          '    SystemUsesLightTheme    REG_DWORD    0x1\r\n',
      }),
    ).toBe(false);

    // Missing key / reg error -> falls back to nativeTheme.shouldUseDarkColors
    expect(
      resolveWindowsTaskbarDarkTheme({
        platform: 'win32',
        fallbackDarkTheme: true,
        queryRegistry: () => {
          throw new Error('ERROR: The system was unable to find the specified registry key or value.');
        },
      }),
    ).toBe(true);
    expect(
      resolveWindowsTaskbarDarkTheme({
        platform: 'win32',
        fallbackDarkTheme: false,
        queryRegistry: () => 'unexpected output',
      }),
    ).toBe(false);

    // Non-Windows platforms skip registry query and return fallback directly
    const darwinQuery = vi.fn(() => 'SystemUsesLightTheme REG_DWORD 0x0');
    expect(
      resolveWindowsTaskbarDarkTheme({
        platform: 'darwin',
        fallbackDarkTheme: false,
        queryRegistry: darwinQuery,
      }),
    ).toBe(false);
    expect(darwinQuery).not.toHaveBeenCalled();
  });

  it('positions the popover relative to the display work area across bottom, top, left, right, and Windows 11 overflow/zeroed tray bounds', async () => {
    const harness = createRuntimeTestHarness({
      platform: 'win32',
      startupArgs: ['nxrpc.exe', '--hidden'],
      workArea: { x: 0, y: 0, width: 1920, height: 1032 },
      trayBounds: { x: 1740, y: 1032, width: 32, height: 48 },
    });
    tempDirs.push(harness.dataDir);

    const runtime = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
    }))!;
    activeRuntimes.push(runtime);

    const tray = harness.createdTrays[0]!;
    const popoverWin = harness.createdWindows.find((w) => w.options.kind === 'popover')!.win;

    const openAndMeasure = (
      workArea: { x: number; y: number; width: number; height: number },
      trayBounds: { x: number; y: number; width: number; height: number },
    ) => {
      if (popoverWin.isVisible()) {
        tray.triggerClick();
      }
      harness.setWorkArea(workArea);
      harness.setTrayBounds(trayBounds);
      tray.triggerClick();
      expect(popoverWin.isVisible()).toBe(true);
      const bounds = popoverWin.getBounds();
      // Invariant: popover always remains strictly inside the display work area
      expect(bounds.x).toBeGreaterThanOrEqual(workArea.x);
      expect(bounds.y).toBeGreaterThanOrEqual(workArea.y);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(workArea.x + workArea.width);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(workArea.y + workArea.height);
      return bounds;
    };

    // Windows 11 bottom taskbar (right-edge tray icon) -> flips above taskbar, clamped horizontally
    expect(
      openAndMeasure(
        { x: 0, y: 0, width: 1920, height: 1032 },
        { x: 1740, y: 1032, width: 32, height: 48 },
      ),
    ).toEqual({ x: 1568, y: 660, width: 344, height: 368 });

    // Windows 11 bottom taskbar (centered tray icon inset within taskbar) -> flips cleanly above workArea bottom
    expect(
      openAndMeasure(
        { x: 0, y: 0, width: 1920, height: 1032 },
        { x: 1200, y: 1040, width: 32, height: 32 },
      ),
    ).toEqual({ x: 1044, y: 660, width: 344, height: 368 });

    // Top taskbar -> opens below taskbar
    expect(
      openAndMeasure(
        { x: 0, y: 48, width: 1920, height: 1032 },
        { x: 1740, y: 0, width: 32, height: 48 },
      ),
    ).toEqual({ x: 1568, y: 52, width: 344, height: 368 });

    // Left taskbar -> anchors cleanly to the right of the taskbar
    expect(
      openAndMeasure(
        { x: 64, y: 0, width: 1856, height: 1080 },
        { x: 0, y: 940, width: 64, height: 32 },
      ),
    ).toEqual({ x: 72, y: 704, width: 344, height: 368 });

    // Right taskbar -> anchors cleanly to the left of the taskbar
    expect(
      openAndMeasure(
        { x: 0, y: 0, width: 1856, height: 1080 },
        { x: 1856, y: 940, width: 64, height: 32 },
      ),
    ).toEqual({ x: 1504, y: 704, width: 344, height: 368 });

    // Windows 11 overflow chevron with zeroed tray rectangle -> anchors near bottom-right of work area
    expect(
      openAndMeasure(
        { x: 0, y: 0, width: 1920, height: 1032 },
        { x: 0, y: 0, width: 0, height: 0 },
      ),
    ).toEqual({ x: 1568, y: 656, width: 344, height: 368 });

    // Windows 11 overflow flyout with non-zero bounds inside bottom-right of work area -> flips above icon and clamps
    expect(
      openAndMeasure(
        { x: 0, y: 0, width: 1920, height: 1032 },
        { x: 1750, y: 940, width: 32, height: 32 },
      ),
    ).toEqual({ x: 1568, y: 568, width: 344, height: 368 });

    // macOS top menu bar geometry preserved
    expect(
      openAndMeasure(
        { x: 0, y: 25, width: 1440, height: 875 },
        { x: 1120, y: 0, width: 28, height: 22 },
      ),
    ).toEqual({ x: 962, y: 26, width: 344, height: 368 });
  });

  it('opens and focuses Full Window while hiding visible popover on Windows tray double-click without altering macOS behavior', async () => {
    const winHarness = createRuntimeTestHarness({
      platform: 'win32',
      startupArgs: ['nxrpc.exe', '--hidden'],
      workArea: { x: 0, y: 0, width: 1920, height: 1032 },
      trayBounds: { x: 1740, y: 1032, width: 32, height: 48 },
    });
    tempDirs.push(winHarness.dataDir);

    const winRuntime = (await createAppRuntime(winHarness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: winHarness.dataDir,
    }))!;
    activeRuntimes.push(winRuntime);

    const winTray = winHarness.createdTrays[0]!;
    const winPopover = winHarness.createdWindows.find((w) => w.options.kind === 'popover')!.win;
    const winFull = winHarness.createdWindows.find((w) => w.options.kind === 'full')!.win;

    // Single-click opens popover; double-click hides popover and opens/focuses Full Window
    winTray.triggerClick();
    expect(winPopover.isVisible()).toBe(true);
    expect(winFull.isVisible()).toBe(false);

    winTray.triggerDoubleClick();
    expect(winPopover.isVisible()).toBe(false);
    expect(winFull.isVisible()).toBe(true);
    expect(winFull.focusedCount).toBe(1);
    expect(winRuntime.getState().fullWindowVisible).toBe(true);
    expect(winRuntime.getState().popoverVisible).toBe(false);

    // Single-click still toggles popover and right-click still opens context menu
    winTray.triggerClick();
    expect(winPopover.isVisible()).toBe(true);
    winTray.triggerClick();
    expect(winPopover.isVisible()).toBe(false);
    winTray.triggerRightClick();
    expect(winTray.poppedMenus).toHaveLength(1);

    // On macOS, tray double-click does not open Full Window
    const macHarness = createRuntimeTestHarness({ platform: 'darwin' });
    tempDirs.push(macHarness.dataDir);
    const macRuntime = (await createAppRuntime(macHarness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: macHarness.dataDir,
    }))!;
    activeRuntimes.push(macRuntime);

    const macTray = macHarness.createdTrays[0]!;
    const macFull = macHarness.createdWindows.find((w) => w.options.kind === 'full')!.win;
    macFull.close();
    expect(macFull.isVisible()).toBe(false);
    macTray.triggerDoubleClick();
    expect(macFull.isVisible()).toBe(false);
  });

  it('suppresses immediate popover reopen when blur hides an open popover right before a tray click, then reopens cleanly after 250ms', async () => {
    let nowMs = 1_700_000_000_000;
    const harness = createRuntimeTestHarness({
      platform: 'win32',
      startupArgs: ['nxrpc.exe', '--hidden'],
      workArea: { x: 0, y: 0, width: 1920, height: 1032 },
      trayBounds: { x: 1740, y: 1032, width: 32, height: 48 },
      now: () => nowMs,
    });
    tempDirs.push(harness.dataDir);

    const runtime = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
    }))!;
    activeRuntimes.push(runtime);

    const tray = harness.createdTrays[0]!;
    const popoverWin = harness.createdWindows.find((w) => w.options.kind === 'popover')!.win;

    // Open popover via tray click
    tray.triggerClick();
    expect(popoverWin.isVisible()).toBe(true);

    // Simulate Windows taskbar focusing on tray click: blur fires first, then click < 250ms later
    popoverWin.triggerBlur();
    expect(popoverWin.isVisible()).toBe(false);
    nowMs += 80;
    tray.triggerClick();
    expect(popoverWin.isVisible()).toBe(false);

    // Reopen popover, blur hides it, then wait >= 250ms -> next tray click opens it cleanly
    nowMs += 300;
    tray.triggerClick();
    expect(popoverWin.isVisible()).toBe(true);

    popoverWin.triggerBlur();
    expect(popoverWin.isVisible()).toBe(false);
    nowMs += 250;
    tray.triggerClick();
    expect(popoverWin.isVisible()).toBe(true);

    // Blur firing while popover is already hidden does not block an immediate tray click
    tray.triggerClick();
    expect(popoverWin.isVisible()).toBe(false);
    popoverWin.triggerBlur();
    nowMs += 10;
    tray.triggerClick();
    expect(popoverWin.isVisible()).toBe(true);
  });

  it('updates the tray tooltip live across unauthenticated, Playing, RPC Paused, Grace Period, and Idle states', async () => {
    vi.useFakeTimers();
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    // 1. Unauthenticated launch -> onboarding tooltip
    const unauthHarness = createRuntimeTestHarness({ platform: 'win32' });
    tempDirs.push(unauthHarness.dataDir);
    const unauthRuntime = (await createAppRuntime(unauthHarness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: unauthHarness.dataDir,
    }))!;
    activeRuntimes.push(unauthRuntime);
    expect(unauthHarness.createdTrays[0]!.currentTooltip).toBe('nxrpc — Sign in to Watcher Account');

    // 2. Authenticated launch with active Play Session -> transitions through Playing, Paused, Grace Period, Idle, and Sign Out
    let currentPresence: Record<string, unknown> = {
      state: 'PLAYING',
      updatedAt: 1_700_000_000,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {
        name: 'Mario Kart World',
        shopUri: 'https://ec.nintendo.com/title_detail/mkw',
        sysDescription: 'Online',
        totalPlayTime: 5000,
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
      platform: 'win32',
      startupArgs: ['nxrpc.exe', '--hidden'],
      fetchImpl: mockFetch,
      discordConnected: true,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir, {
      targetNsaId: 'nsa-target',
      discordClientId: '111111111111111111',
    });

    const runtime = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;
    activeRuntimes.push(runtime);

    const tray = harness.createdTrays[0]!;
    expect(tray.currentTooltip).toBe('nxrpc — Playing Mario Kart World');

    // Pause RPC -> RPC Paused
    await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { publishRpc: false });
    expect(tray.currentTooltip).toBe('nxrpc — RPC Paused');

    // Resume RPC -> Playing Mario Kart World
    await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { publishRpc: true });
    expect(tray.currentTooltip).toBe('nxrpc — Playing Mario Kart World');

    // Target Profile switches titles -> Playing Splatoon 3
    currentPresence = {
      state: 'PLAYING',
      updatedAt: 1_700_000_010,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {
        name: 'Splatoon 3',
        shopUri: 'https://ec.nintendo.com/title_detail/splat3',
        sysDescription: 'Turf War',
        totalPlayTime: 1200,
        firstPlayedAt: 1_650_000_000,
      },
    };
    await harness.invoke(IPC_CHANNELS.POLL_NOW);
    expect(tray.currentTooltip).toBe('nxrpc — Playing Splatoon 3');

    // Target Profile stops reporting active gameplay -> Grace Period (Splatoon 3)
    currentPresence = {
      state: 'ONLINE',
      updatedAt: 1_700_000_020,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {},
    };
    await harness.invoke(IPC_CHANNELS.POLL_NOW);
    expect(tray.currentTooltip).toBe('nxrpc — Grace Period (Splatoon 3)');

    // Grace Period expires -> Idle
    await vi.advanceTimersByTimeAsync(180_000);
    expect(tray.currentTooltip).toBe('nxrpc — Idle');

    // Sign out -> Sign in to Watcher Account
    await harness.invoke(IPC_CHANNELS.SIGN_OUT);
    expect(tray.currentTooltip).toBe('nxrpc — Sign in to Watcher Account');
  });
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
      discordClientId: '111111111111111111',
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
      'Check for Updates',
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
      'Check for Updates',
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

    const quitItem = menu2[5]!;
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
    await h1.invoke(IPC_CHANNELS.SET_DISCORD_CLIENT_ID, '555666777888999000');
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
    expect(restored.discordClientId).toBe('555666777888999000');
    expect(h2.dockCalls).toEqual([true]);
    expect(h2.loginItemCalls).toEqual([true]);
  });

  it('defaults onboardingCompleted to false, serializes it only when true, and preserves it across SettingsStore updates', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nxrpc-settings-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);

    const initial = await store.load();
    expect(initial.onboardingCompleted).toBe(false);

    // Saving default false omits onboardingCompleted from settings.json
    await store.update({ showInDock: true });
    const rawBefore = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>;
    expect(rawBefore).not.toHaveProperty('onboardingCompleted');
    expect((await store.load()).onboardingCompleted).toBe(false);

    // Updating onboardingCompleted to true serializes and persists it
    const completed = await store.update({ onboardingCompleted: true });
    expect(completed.onboardingCompleted).toBe(true);
    const rawCompleted = JSON.parse(
      fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(rawCompleted.onboardingCompleted).toBe(true);
    expect((await store.load()).onboardingCompleted).toBe(true);

    // Unrelated update preserves onboardingCompleted: true
    await store.update({ showInDock: false });
    expect((await store.load()).onboardingCompleted).toBe(true);

    // Resetting to false removes the key from settings.json
    await store.update({ onboardingCompleted: false });
    const rawReset = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>;
    expect(rawReset).not.toHaveProperty('onboardingCompleted');
    expect((await store.load()).onboardingCompleted).toBe(false);
  });
});
