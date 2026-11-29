import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../../src/main/appRuntime';
import type { DiscordActivityInput, DiscordTransport } from '../../src/main/discordTransport';
import type {
  ElectronHost,
  HostImage,
  HostOAuthWindow,
  HostTray,
  HostWindow,
  HostWindowOptions,
  OAuthWindowOptions,
  Rectangle,
} from '../../src/main/electronHost';
import { IPC_CHANNELS } from '../../src/shared/ipc';
import type { AppShellState } from '../../src/shared/types';

function createDiscordRuntimeHarness(options: {
  dataDir?: string;
  discordOnline?: boolean;
  failNextConnect?: boolean;
  fetchImpl: typeof globalThis.fetch;
}) {
  const dataDir = options.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'nxrpc-ticket05-'));
  let discordOnline = options.discordOnline ?? true;
  let connected = false;
  let connectedClientId: string | null = null;
  let failNextConnect = options.failNextConnect ?? false;
  const disconnectListeners = new Set<() => void>();

  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const sentMessages: Array<{ kind: 'popover' | 'full'; channel: string; payload: AppShellState }> = [];
  const connectCalls: string[] = [];
  const disconnectCalls: number[] = [];
  const discordEvents: Array<{ type: 'set'; activity: DiscordActivityInput } | { type: 'clear' }> = [];

  const makeWindow = (winOpts: HostWindowOptions): HostWindow => {
    let visible = winOpts.show;
    let destroyed = false;
    let bounds: Rectangle = { x: 0, y: 0, width: winOpts.width, height: winOpts.height };
    const closeListeners: Array<(event: { preventDefault: () => void }) => void> = [];
    return {
      loadView: async () => {},
      show: () => {
        visible = true;
      },
      hide: () => {
        visible = false;
      },
      focus: () => {},
      close: () => {
        let prevented = false;
        for (const fn of closeListeners) fn({ preventDefault: () => (prevented = true) });
        if (!prevented) {
          destroyed = true;
          visible = false;
        }
      },
      destroy: () => {
        destroyed = true;
        visible = false;
      },
      isVisible: () => visible,
      isDestroyed: () => destroyed,
      setBounds: (next) => {
        bounds = { ...bounds, ...next };
      },
      getBounds: () => bounds,
      send: (channel, payload) => {
        sentMessages.push({
          kind: winOpts.kind,
          channel,
          payload: payload as AppShellState,
        });
      },
      onClose: (fn) => closeListeners.push(fn),
      onClosed: () => {},
      onBlur: () => {},
    };
  };

  const host: ElectronHost = {
    requestSingleInstanceLock: () => true,
    onSecondInstance: () => {},
    onBeforeQuit: () => {},
    onWindowAllClosed: () => {},
    quit: () => {},
    setDockVisible: () => {},
    setLaunchAtLogin: () => {},
    createWindow: makeWindow,
    createOAuthWindow: (_opts: OAuthWindowOptions): HostOAuthWindow => ({
      loadURL: async () => {},
      focus: () => {},
      close: () => {},
      destroy: () => {},
      isDestroyed: () => false,
      onWillRedirect: () => {},
      onWillNavigate: () => {},
      onClosed: () => {},
    }),
    createTemplateImage: (): HostImage => ({
      setTemplateImage: () => {},
      isTemplateImage: () => true,
    }),
    createTray: (): HostTray => ({
      onClick: () => {},
      onRightClick: () => {},
      getBounds: () => ({ x: 1000, y: 0, width: 24, height: 22 }),
      popUpContextMenu: () => {},
      setToolTip: () => {},
      destroy: () => {},
    }),
    getWorkAreaForPoint: () => ({ x: 0, y: 25, width: 1440, height: 875 }),
    handleIpc: (channel, handler) => {
      ipcHandlers.set(channel, handler);
    },
    removeIpcHandler: (channel) => {
      ipcHandlers.delete(channel);
    },
    getUserDataPath: () => dataDir,
    openExternal: async () => {},
    clearPartitionStorage: async () => {},
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (plainText) =>
        Buffer.from(`enc-v1:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8'),
      decryptStringAsync: async (encrypted) => {
        const raw = encrypted.toString('utf8');
        if (!raw.startsWith('enc-v1:')) throw new Error('Invalid vault blob');
        return {
          result: Buffer.from(raw.slice('enc-v1:'.length), 'base64').toString('utf8'),
          shouldReEncrypt: false,
        };
      },
    },
    now: () => Date.now(),
  };

  const discordTransport: DiscordTransport = {
    isConnected: () => connected,
    connect: async (clientId: string) => {
      connectCalls.push(clientId);
      if (!discordOnline || failNextConnect) {
        failNextConnect = false;
        connected = false;
        throw new Error('Could not connect to Discord client');
      }
      connected = true;
      connectedClientId = clientId;
    },
    disconnect: async () => {
      disconnectCalls.push(Date.now());
      connected = false;
      connectedClientId = null;
    },
    setActivity: async (activity) => {
      if (!connected) {
        throw new Error('Discord IPC is not connected');
      }
      discordEvents.push({ type: 'set', activity });
    },
    clearActivity: async () => {
      if (!connected) return;
      discordEvents.push({ type: 'clear' });
    },
    onDisconnected: (listener) => {
      disconnectListeners.add(listener);
      return () => {
        disconnectListeners.delete(listener);
      };
    },
  };

  const invoke = async <T = AppShellState>(channel: string, ...args: unknown[]): Promise<T> => {
    const handler = ipcHandlers.get(channel);
    if (!handler) {
      throw new Error(`Missing IPC handler: ${channel}`);
    }
    return (await handler({}, ...args)) as T;
  };

  return {
    dataDir,
    host,
    discordTransport,
    sentMessages,
    connectCalls,
    disconnectCalls,
    discordEvents,
    getConnectedClientId: () => connectedClientId,
    setDiscordOnline: (next: boolean) => {
      discordOnline = next;
    },
    simulateUnexpectedDisconnect: () => {
      discordOnline = false;
      connected = false;
      connectedClientId = null;
      for (const listener of [...disconnectListeners]) {
        listener();
      }
    },
    invoke,
  };
}

function seedAuthenticatedVault(dataDir: string, targetNsaId = 'nsa-target') {
  const vaultPayload = {
    sessionToken: 'sess-t5',
    coralAccessToken: 'coral-t5-v1',
    coralTokenExpiresAtMs: Date.now() + 7_200_000,
    activeFProvider: 'imink',
    watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherT5' },
    nsoVersion: '2.10.1',
  };
  const encoded = Buffer.from(JSON.stringify(vaultPayload), 'utf8').toString('base64');
  fs.writeFileSync(path.join(dataDir, 'auth-session.vault'), `enc-v1:${encoded}`, 'utf8');
  fs.writeFileSync(
    path.join(dataDir, 'settings.json'),
    JSON.stringify({ fProviderCustomUrl: null, targetNsaId }, null, 2),
    'utf8',
  );
}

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

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        return new Response(
          JSON.stringify({
            status: 0,
            result: {
              friends: [
                {
                  nsaId: 'nsa-target',
                  name: 'Main Switch',
                  imageUri: null,
                  presence: currentPresence,
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createDiscordRuntimeHarness({ fetchImpl: mockFetch, discordOnline: true });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir);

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
          smallImageKey: 'badge_switch_2',
          smallImageText: 'Nintendo Switch 2',
          startTimestampSec: Math.floor(t0 / 1000),
        },
      },
    ]);
    expect(runtime.getState().preview.outgoingDiscordPayload).toEqual({
      details: 'Mario Kart World',
      state: 'Online Knockout Tour · 24 Players',
      large_image: exact256Uri,
      large_text: 'Mario Kart World',
      small_image: 'badge_switch_2',
      small_text: 'Nintendo Switch 2',
      timestamps: { start: Math.floor(t0 / 1000) },
      status_display_type: 'Details',
    });

    // Toggling Show sysDescription and Console Generation Badge off re-publishes without state/small_image
    const toggledOff = await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, {
      showSysDescription: false,
      showConsoleBadge: false,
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
      details: 'Mario Kart World',
      large_image: exact256Uri,
      large_text: 'Mario Kart World',
      timestamps: { start: Math.floor(t0 / 1000) },
      status_display_type: 'Details',
    });

    // Turn toggles back on, and verify >256-char imageUri on Switch 2 falls back to switch2_default
    await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, {
      showSysDescription: true,
      showConsoleBadge: true,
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
        smallImageKey: 'badge_switch_2',
        smallImageText: 'Nintendo Switch 2',
        startTimestampSec: Math.floor(t0 / 1000),
      },
    });
    expect(overLimitState.preview.outgoingDiscordPayload).toEqual({
      details: 'Mario Kart World',
      large_image: 'switch2_default',
      large_text: 'Mario Kart World',
      small_image: 'badge_switch_2',
      small_text: 'Nintendo Switch 2',
      timestamps: { start: Math.floor(t0 / 1000) },
      status_display_type: 'Details',
    });

    // Non-https imageUri on Switch 1 falls back to switch_default and maps Switch 1 small_image/small_text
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
        smallImageKey: 'badge_switch',
        smallImageText: 'Nintendo Switch',
        startTimestampSec: Math.floor(Date.now() / 1000),
      },
    });
    const serialized = JSON.stringify(sw1State);
    expect(serialized).not.toContain('totalPlayTime');
    expect(serialized).not.toContain('firstPlayedAt');
  });

  it('runs a 15-second auto-reconnect loop, preserves startedAt when Discord starts or restarts mid-session, and handles disconnects during Grace Period', async () => {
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

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        return new Response(
          JSON.stringify({
            status: 0,
            result: {
              friends: [
                {
                  nsaId: 'nsa-target',
                  name: 'Main Switch',
                  imageUri: null,
                  presence: currentPresence,
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createDiscordRuntimeHarness({ fetchImpl: mockFetch, discordOnline: false });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir);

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
      queuedForDiscordReconnect: expect.objectContaining({ details: 'Mario Kart World' }),
    });

    // 14s later: must NOT retry before 15s
    await vi.advanceTimersByTimeAsync(14_000);
    expect(harness.connectCalls).toHaveLength(1);

    // At 15s: retries connect while Discord is still offline -> fails cleanly and schedules next 15s attempt
    await vi.advanceTimersByTimeAsync(1_000);
    expect(harness.connectCalls).toHaveLength(2);
    expect(runtime.getState().preview.mode).toBe('discord_offline');
    expect(harness.discordEvents).toEqual([]);

    // Discord launches -> after 15s reconnect fires, connects, and immediately pushes preserved startedAt = t0!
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

    // Discord closes/restarts mid-session -> immediate transition to discord_offline, then reconnects at 15s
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

    // Enter Grace Period while connected -> then Discord disconnects during Grace -> reconnects in Grace!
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

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        return new Response(
          JSON.stringify({
            status: 0,
            result: {
              friends: [
                {
                  nsaId: 'nsa-target',
                  name: 'Main Switch',
                  imageUri: null,
                  presence: currentPresence,
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createDiscordRuntimeHarness({ fetchImpl: mockFetch, discordOnline: true });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir);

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

    // While paused, Target switches to Splatoon 3 at t1 -> snapshot updates, zero Discord publishing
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

    // Discord disconnects while paused -> preview stays paused; resuming while Discord offline moves to discord_offline!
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

    // Target enters Grace Period -> pausing during Grace immediately calls clearActivity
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

  it('uses bundled default Discord Client ID, persists custom override across restart, reconnects immediately with preserved startedAt, and reverts to default', async () => {
    vi.useFakeTimers();
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        return new Response(
          JSON.stringify({
            status: 0,
            result: {
              friends: [
                {
                  nsaId: 'nsa-target',
                  name: 'Main Switch',
                  imageUri: null,
                  presence: {
                    state: 'PLAYING',
                    updatedAt: 1700000000,
                    logoutAt: 0,
                    platform: 'Switch 2',
                    game: {
                      name: 'Mario Kart World',
                      shopUri: 'https://ec.nintendo.com/title_detail/mkw',
                      sysDescription: 'Knockout Tour',
                    },
                  },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createDiscordRuntimeHarness({ fetchImpl: mockFetch, discordOnline: true });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir);

    const runtime1 = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;

    expect(runtime1.getState().discordClientId).toBeNull();
    expect(harness.connectCalls).toEqual(['1348593621048320000']);
    expect(harness.getConnectedClientId()).toBe('1348593621048320000');

    // Override Discord Client ID in Settings -> disconnects old client, reconnects with custom ID, preserves startedAt
    await vi.advanceTimersByTimeAsync(20_000);
    const overridden = await harness.invoke(IPC_CHANNELS.SET_DISCORD_CLIENT_ID, ' 987654321098765432 ');
    expect(overridden.discordClientId).toBe('987654321098765432');
    expect(harness.disconnectCalls).toHaveLength(1);
    expect(harness.connectCalls.at(-1)).toBe('987654321098765432');
    expect(harness.getConnectedClientId()).toBe('987654321098765432');
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({
        details: 'Mario Kart World',
        startTimestampSec: Math.floor(t0 / 1000),
      }),
    });

    // Simulate restart -> restores custom Discord Client ID from settings.json
    runtime1.quit();
    const runtime2 = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;
    activeRuntimes.push(runtime2);

    expect(runtime2.getState().discordClientId).toBe('987654321098765432');
    expect(harness.connectCalls.at(-1)).toBe('987654321098765432');
    expect(runtime2.getState().preview.startedAtEpochMs).toBe(t0);

    // Clearing custom override reverts to bundled default Discord Client ID
    const reverted = await harness.invoke(IPC_CHANNELS.SET_DISCORD_CLIENT_ID, null);
    expect(reverted.discordClientId).toBeNull();
    expect(harness.connectCalls.at(-1)).toBe('1348593621048320000');
    expect(harness.getConnectedClientId()).toBe('1348593621048320000');
  });
});
