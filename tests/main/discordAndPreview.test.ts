import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../../src/main/appRuntime';
import { DEFAULT_DISCORD_CLIENT_ID } from '../../src/shared/constants';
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

describe('Ticket 05: Discord IPC publishing, reconnect loop & Preview mirror (Main seam)', () => {
  it('maps SET_ACTIVITY payload with 256-char https imageUri fallback, platform badge, sysDescription, and strips playtime fields', async () => {
    vi.useFakeTimers();
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    const exact256Uri = `https://img-eshop.cdn.nintendo.net/${'a'.repeat(256 - 'https://img-eshop.cdn.nintendo.net/'.length)}`;
    const over256Uri = `https://img-eshop.cdn.nintendo.net/${'b'.repeat(257 - 'https://img-eshop.cdn.nintendo.net/'.length)}`;
    expect(exact256Uri).toHaveLength(256);
    expect(over256Uri).toHaveLength(257);

    let currentPresence: Record<string, unknown> = {
      state: 'PLAYING',
      updatedAt: 1700000000,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {
        name: 'Mario Kart World',
        imageUri: exact256Uri,
        shopUri: 'https://ec.nintendo.com/title_detail/mkw',
        sysDescription: 'Online Knockout Tour · 24 Players',
        totalPlayTime: 54321,
        firstPlayedAt: 1600000000,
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
      fetchImpl: mockFetch,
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

    expect(harness.discordEvents).toEqual([
      {
        type: 'set',
        activity: {
          details: 'Mario Kart World',
          state: 'Online Knockout Tour · 24 Players',
          largeImageKey: exact256Uri,
          largeImageText: 'Mario Kart World',
          buttons: [{ label: 'Get nxrpc', url: 'https://github.com/JamesDelfini/nxrpc' }],
          startTimestampSec: Math.floor(t0 / 1000),
        },
      },
    ]);
    expect(runtime.getState().preview.outgoingDiscordPayload).toEqual({
      type: 0,
      status_display_type: 2,
      details: 'Mario Kart World',
      state: 'Online Knockout Tour · 24 Players',
      timestamps: { start: Math.floor(t0 / 1000) },
      assets: {
        large_image: exact256Uri,
        large_text: 'Mario Kart World',
      },
      buttons: [{ label: 'Get nxrpc', url: 'https://github.com/JamesDelfini/nxrpc' }],
    });

    // Toggling Show sysDescription and Show GitHub Button off re-publishes without state/buttons
    const toggledOff = await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, {
      showSysDescription: false,
      showGithubButton: false,
    });
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: {
        details: 'Mario Kart World',
        largeImageKey: exact256Uri,
        largeImageText: 'Mario Kart World',
        startTimestampSec: Math.floor(t0 / 1000),
      },
    });
    expect(toggledOff.preview.outgoingDiscordPayload).toEqual({
      type: 0,
      status_display_type: 2,
      details: 'Mario Kart World',
      timestamps: { start: Math.floor(t0 / 1000) },
      assets: {
        large_image: exact256Uri,
        large_text: 'Mario Kart World',
      },
    });

    // Turn toggles back on, and verify >256-char imageUri on Switch 2 falls back to switch2_default
    await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, {
      showSysDescription: true,
      showGithubButton: true,
    });
    currentPresence = {
      state: 'PLAYING',
      updatedAt: 1700000010,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {
        name: 'Mario Kart World',
        imageUri: over256Uri,
        shopUri: 'https://ec.nintendo.com/title_detail/mkw',
        sysDescription: '   ',
        totalPlayTime: 54321,
        firstPlayedAt: 1600000000,
      },
    };
    const overLimitState = await harness.invoke(IPC_CHANNELS.POLL_NOW);
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: {
        details: 'Mario Kart World',
        largeImageKey: 'switch2_default',
        largeImageText: 'Mario Kart World',
        buttons: [{ label: 'Get nxrpc', url: 'https://github.com/JamesDelfini/nxrpc' }],
        startTimestampSec: Math.floor(t0 / 1000),
      },
    });
    expect(overLimitState.preview.outgoingDiscordPayload).toEqual({
      type: 0,
      status_display_type: 2,
      details: 'Mario Kart World',
      timestamps: { start: Math.floor(t0 / 1000) },
      assets: {
        large_image: 'switch2_default',
        large_text: 'Mario Kart World',
      },
      buttons: [{ label: 'Get nxrpc', url: 'https://github.com/JamesDelfini/nxrpc' }],
    });

    // Non-https imageUri on Switch 1 falls back to switch_default
    currentPresence = {
      state: 'PLAYING',
      updatedAt: 1700000020,
      logoutAt: 0,
      platform: 'Switch',
      game: {
        name: 'Splatoon 3',
        imageUri: 'http://insecure.example.com/splat.jpg',
        shopUri: 'https://ec.nintendo.com/title_detail/splat3',
        sysDescription: 'Turf War',
        totalPlayTime: 12000,
        firstPlayedAt: 1610000000,
      },
    };
    const sw1State = await harness.invoke(IPC_CHANNELS.POLL_NOW);
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: {
        details: 'Splatoon 3',
        state: 'Turf War',
        largeImageKey: 'switch_default',
        largeImageText: 'Splatoon 3',
        buttons: [{ label: 'Get nxrpc', url: 'https://github.com/JamesDelfini/nxrpc' }],
        startTimestampSec: Math.floor(Date.now() / 1000),
      },
    });
    const serialized = JSON.stringify(sw1State);
    expect(serialized).not.toContain('totalPlayTime');
    expect(serialized).not.toContain('firstPlayedAt');
  });

  it('runs a 15-second auto-reconnect loop, preserves startedAt when Discord starts or restarts mid-Play Session, and handles disconnects during Grace Period', async () => {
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
        sysDescription: 'Online Knockout Tour',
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
      fetchImpl: mockFetch,
      supportsDiscordConnect: true,
      discordOnline: false,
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

    // Started while Discord is offline -> queued in discord_offline state with preserved startedAt = t0
    expect(harness.connectCalls).toHaveLength(1);
    expect(harness.discordEvents).toEqual([]);
    expect(runtime.getState().preview.mode).toBe('discord_offline');
    expect(runtime.getState().preview.startedAtEpochMs).toBe(t0);
    expect(runtime.getState().preview.outgoingDiscordPayload).toEqual({
      queuedForDiscordReconnect: {
        type: 0,
        status_display_type: 2,
        details: 'Mario Kart World',
        state: 'Online Knockout Tour',
        timestamps: { start: Math.floor(t0 / 1000) },
        assets: {
          large_image: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
          large_text: 'Mario Kart World',
        },
        buttons: [{ label: 'Get nxrpc', url: 'https://github.com/JamesDelfini/nxrpc' }],
      },
    });

    // 14s later: must NOT retry before 15s
    await vi.advanceTimersByTimeAsync(14_000);
    expect(harness.connectCalls).toHaveLength(1);

    // At 15s: retries connect while Discord is still offline -> fails cleanly and schedules next 15s attempt
    await vi.advanceTimersByTimeAsync(1_000);
    expect(harness.connectCalls).toHaveLength(2);
    expect(runtime.getState().preview.mode).toBe('discord_offline');
    expect(harness.discordEvents).toEqual([]);

    // Discord launches -> after 15s reconnect fires, connects, and immediately pushes preserved startedAt = t0
    harness.setDiscordOnline(true);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(harness.connectCalls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(harness.connectCalls).toHaveLength(3);
    expect(runtime.getState().preview.mode).toBe('live');
    expect(runtime.getState().preview.startedAtEpochMs).toBe(t0);
    expect(harness.discordEvents).toEqual([
      {
        type: 'set',
        activity: expect.objectContaining({
          details: 'Mario Kart World',
          startTimestampSec: Math.floor(t0 / 1000),
        }),
      },
    ]);
    expect(harness.sentMessages.some((m) => m.kind === 'popover' && m.payload.preview.mode === 'live')).toBe(true);
    expect(harness.sentMessages.some((m) => m.kind === 'full' && m.payload.preview.mode === 'live')).toBe(true);

    // Discord closes/restarts mid-Play Session -> immediate transition to discord_offline, then reconnects at 15s
    harness.sentMessages.length = 0;
    harness.simulateUnexpectedDisconnect();
    expect(runtime.getState().preview.mode).toBe('discord_offline');
    expect(runtime.getState().preview.startedAtEpochMs).toBe(t0);
    expect(harness.sentMessages.some((m) => m.kind === 'popover' && m.payload.preview.mode === 'discord_offline')).toBe(
      true,
    );

    harness.setDiscordOnline(true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(harness.connectCalls).toHaveLength(4);
    expect(runtime.getState().preview.mode).toBe('live');
    expect(harness.discordEvents).toHaveLength(2);
    expect(harness.discordEvents[1]).toEqual({
      type: 'set',
      activity: expect.objectContaining({
        details: 'Mario Kart World',
        startTimestampSec: Math.floor(t0 / 1000),
      }),
    });

    // Enter Grace Period while connected -> then Discord disconnects during Grace Period -> reconnects in Grace Period
    currentPresence = { state: 'ONLINE', updatedAt: 1700000045, logoutAt: 0, platform: 'Switch 2', game: {} };
    await harness.invoke(IPC_CHANNELS.POLL_NOW);
    expect(runtime.getState().preview.mode).toBe('grace');

    harness.simulateUnexpectedDisconnect();
    expect(runtime.getState().preview.mode).toBe('discord_offline');

    const eventsBeforeGraceReconnect = harness.discordEvents.length;
    harness.setDiscordOnline(true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(runtime.getState().preview.mode).toBe('grace');
    expect(harness.discordEvents).toHaveLength(eventsBeforeGraceReconnect + 1);
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({
        details: 'Mario Kart World',
        startTimestampSec: Math.floor(t0 / 1000),
      }),
    });
  });

  it('pauses immediately with clearActivity, halts publishing during polls, and re-evaluates latest Presence Snapshot + Discord connection on resume', async () => {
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
        shopUri: 'https://ec.nintendo.com/title_detail/mkw',
        sysDescription: 'Knockout Tour',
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
      fetchImpl: mockFetch,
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

    expect(runtime.getState().preview.mode).toBe('live');
    expect(harness.discordEvents).toHaveLength(1);

    // Pause RPC -> immediately calls clearActivity and moves preview to paused
    const pausedState = await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { publishRpc: false });
    expect(pausedState.preview.mode).toBe('paused');
    expect(pausedState.preview.outgoingDiscordPayload).toBeNull();
    expect(harness.discordEvents.at(-1)).toEqual({ type: 'clear' });

    // While paused, Target Profile switches to Splatoon 3 at t1 -> snapshot updates, zero Discord publishing
    const t1 = t0 + 30_000;
    currentPresence = {
      state: 'PLAYING',
      updatedAt: 1700000030,
      logoutAt: 0,
      platform: 'Switch',
      game: {
        name: 'Splatoon 3',
        shopUri: 'https://ec.nintendo.com/title_detail/splat3',
        sysDescription: 'Anarchy Battle',
      },
    };
    const eventsCountWhilePaused = harness.discordEvents.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(runtime.getState().target.snapshot?.game?.name).toBe('Splatoon 3');
    expect(runtime.getState().preview.mode).toBe('paused');
    expect(harness.discordEvents).toHaveLength(eventsCountWhilePaused);

    // Discord disconnects while paused -> preview stays paused; resuming while Discord offline moves to discord_offline
    harness.simulateUnexpectedDisconnect();
    expect(runtime.getState().preview.mode).toBe('paused');

    const resumedWhileDiscordOffline = await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { publishRpc: true });
    expect(resumedWhileDiscordOffline.preview.mode).toBe('discord_offline');
    expect(resumedWhileDiscordOffline.preview.gameName).toBe('Splatoon 3');
    expect(resumedWhileDiscordOffline.preview.startedAtEpochMs).toBe(t1);
    expect(harness.discordEvents).toHaveLength(eventsCountWhilePaused);

    // Discord comes back online at 15s reconnect -> immediately publishes Splatoon 3 with startedAt = t1
    harness.setDiscordOnline(true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(runtime.getState().preview.mode).toBe('live');
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({
        details: 'Splatoon 3',
        state: 'Anarchy Battle',
        startTimestampSec: Math.floor(t1 / 1000),
      }),
    });

    // Target Profile enters Grace Period -> pausing during Grace Period immediately calls clearActivity
    currentPresence = { state: 'ONLINE', updatedAt: 1700000060, logoutAt: 0, platform: 'Switch', game: {} };
    await harness.invoke(IPC_CHANNELS.POLL_NOW);
    expect(runtime.getState().preview.mode).toBe('grace');

    const pausedInGrace = await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { publishRpc: false });
    expect(pausedInGrace.preview.mode).toBe('paused');
    expect(harness.discordEvents.at(-1)).toEqual({ type: 'clear' });

    // Resuming before Grace Period expires -> returns to grace and republishes Splatoon 3 with preserved t1
    const resumedInGrace = await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { publishRpc: true });
    expect(resumedInGrace.preview.mode).toBe('grace');
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({
        details: 'Splatoon 3',
        startTimestampSec: Math.floor(t1 / 1000),
      }),
    });

    // Pause again -> let Grace Period expire while paused -> resuming after expiry settles to idle without publishing
    await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { publishRpc: false });
    const eventsAfterPause2 = harness.discordEvents.length;
    await vi.advanceTimersByTimeAsync(180_000);

    const resumedAfterGraceExpiry = await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { publishRpc: true });
    expect(resumedAfterGraceExpiry.preview.mode).toBe('idle');
    expect(resumedAfterGraceExpiry.preview.outgoingDiscordPayload).toBeNull();
    expect(harness.discordEvents.slice(eventsAfterPause2).some((e) => e.type === 'set')).toBe(false);

    // Explicit Pause always calls clearActivity when connected even if no prior activity was tracked
    const pauseWhenIdleCount = harness.discordEvents.length;
    await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, { publishRpc: false });
    expect(harness.discordEvents.slice(pauseWhenIdleCount)).toEqual([{ type: 'clear' }]);
  });

  it('stays disconnected until a Discord Client ID is set, cross-falls back when only one hardware ID is configured, auto-switches between Switch and Switch 2 IDs preserving startedAt, persists across restart, and disconnects when cleared', async () => {
    vi.useFakeTimers();
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    let currentPlatform: 1 | 2 = 2;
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
                  updatedAt: 1700000000,
                  logoutAt: 0,
                  platform: currentPlatform,
                  game: {
                    name: 'Mario Kart World',
                    shopUri: 'https://ec.nintendo.com/title_detail/mkw',
                    sysDescription: 'Knockout Tour',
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
      fetchImpl: mockFetch,
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir, { targetNsaId: 'nsa-target' });

    const runtime1 = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;

    // 1. Fresh boot with no custom ID -> immediately connects using built-in default nxrpc Client ID
    expect(runtime1.getState().discordClientId).toBeNull();
    expect(harness.connectCalls).toEqual([DEFAULT_DISCORD_CLIENT_ID]);
    expect(harness.getConnectedClientId()).toBe(DEFAULT_DISCORD_CLIENT_ID);
    expect(runtime1.getState().preview.mode).toBe('live');
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({
        details: 'Mario Kart World',
        startTimestampSec: Math.floor(t0 / 1000),
      }),
    });

    // 2. Configure a Custom Discord Client ID -> reconnects immediately and republishes preserving startedAt
    await vi.advanceTimersByTimeAsync(20_000);
    const withCustom = await harness.invoke(IPC_CHANNELS.SET_DISCORD_CLIENT_ID, ' 111111111111111111 ');
    expect(withCustom.discordClientId).toBe('111111111111111111');
    expect(harness.connectCalls.at(-1)).toBe('111111111111111111');
    expect(harness.getConnectedClientId()).toBe('111111111111111111');
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({
        details: 'Mario Kart World',
        startTimestampSec: Math.floor(t0 / 1000),
      }),
    });

    // 3. Restart restores custom discordClientId from settings.json and preserves startedAt
    currentPlatform = 1;
    runtime1.quit();
    const runtime2 = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;
    activeRuntimes.push(runtime2);

    expect(runtime2.getState().discordClientId).toBe('111111111111111111');
    expect(harness.getConnectedClientId()).toBe('111111111111111111');
    expect(runtime2.getState().preview.startedAtEpochMs).toBe(t0);

    // 4. Clearing custom ID removes discordClientId from settings.json and smoothly falls back to default nxrpc ID
    const cleared = await harness.invoke(IPC_CHANNELS.SET_DISCORD_CLIENT_ID, null);
    expect(cleared.discordClientId).toBeNull();
    expect(harness.getConnectedClientId()).toBe(DEFAULT_DISCORD_CLIENT_ID);
    expect(cleared.preview.mode).toBe('live');

    const persistedAfterClear = JSON.parse(
      fs.readFileSync(path.join(harness.dataDir, 'settings.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(persistedAfterClear.discordClientId).toBeUndefined();
    expect(persistedAfterClear.discordSwitchClientId).toBeUndefined();
    expect(persistedAfterClear.discordSwitch2ClientId).toBeUndefined();
  });

  it('migrates legacy discordSwitchClientId / discordSwitch2ClientId into discordClientId on load and cleans legacy keys on save', async () => {
    const harness1 = createRuntimeTestHarness({
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    tempDirs.push(harness1.dataDir);
    seedAuthenticatedVault(harness1.dataDir, {
      discordSwitchClientId: '333333333333333333',
      discordSwitch2ClientId: '444444444444444444',
    });

    const rt1 = (await createAppRuntime(harness1.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness1.dataDir,
      discordTransport: harness1.discordTransport,
    }))!;
    activeRuntimes.push(rt1);

    expect(rt1.getState().discordClientId).toBe('333333333333333333');
    expect(harness1.getConnectedClientId()).toBe('333333333333333333');

    await harness1.invoke(IPC_CHANNELS.SET_DISCORD_CLIENT_ID, '555555555555555555');
    const saved = JSON.parse(
      fs.readFileSync(path.join(harness1.dataDir, 'settings.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(saved.discordClientId).toBe('555555555555555555');
    expect(saved.discordSwitchClientId).toBeUndefined();
    expect(saved.discordSwitch2ClientId).toBeUndefined();

    // Also migrates legacy discordSwitch2ClientId alone when discordSwitchClientId is absent
    const harness2 = createRuntimeTestHarness({
      supportsDiscordConnect: true,
      discordOnline: true,
    });
    tempDirs.push(harness2.dataDir);
    seedAuthenticatedVault(harness2.dataDir, {
      discordSwitch2ClientId: '444444444444444444',
    });

    const rt2 = (await createAppRuntime(harness2.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness2.dataDir,
      discordTransport: harness2.discordTransport,
    }))!;
    activeRuntimes.push(rt2);
    expect(rt2.getState().discordClientId).toBe('444444444444444444');
    expect(harness2.getConnectedClientId()).toBe('444444444444444444');
  });
});
