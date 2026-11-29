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

function createRuntimeHarness(options: {
  dataDir?: string;
  discordConnected?: boolean;
  fetchImpl: typeof globalThis.fetch;
  random?: () => number;
}) {
  const dataDir = options.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'nxrpc-ticket04-'));
  let discordConnected = options.discordConnected ?? true;

  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const openedExternalUrls: string[] = [];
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
      send: () => {},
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
    openExternal: async (url) => {
      openedExternalUrls.push(url);
    },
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
    isConnected: () => discordConnected,
    setActivity: async (activity) => {
      discordEvents.push({ type: 'set', activity });
    },
    clearActivity: async () => {
      discordEvents.push({ type: 'clear' });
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
    openedExternalUrls,
    discordEvents,
    setDiscordConnected: (next: boolean) => {
      discordConnected = next;
    },
    invoke,
  };
}

function seedAuthenticatedVault(
  dataDir: string,
  options: { targetNsaId?: string | null; coralTokenExpiresAtMs?: number | null } = {},
) {
  const vaultPayload = {
    sessionToken: 'sess-t4',
    coralAccessToken: 'coral-t4-v1',
    coralTokenExpiresAtMs: options.coralTokenExpiresAtMs ?? Date.now() + 7_200_000,
    activeFProvider: 'imink',
    watcherAccount: { country: 'US', language: 'en-US', displayName: 'WatcherT4' },
    nsoVersion: '2.10.1',
  };
  const encoded = Buffer.from(JSON.stringify(vaultPayload), 'utf8').toString('base64');
  fs.writeFileSync(path.join(dataDir, 'auth-session.vault'), `enc-v1:${encoded}`, 'utf8');

  if (options.targetNsaId !== undefined) {
    fs.writeFileSync(
      path.join(dataDir, 'settings.json'),
      JSON.stringify({ fProviderCustomUrl: null, targetNsaId: options.targetNsaId }, null, 2),
      'utf8',
    );
  }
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

describe('Ticket 04: Adaptive polling, backoff, Play Session & Grace Period (Main seam)', () => {
  it('polls /v3/Friend/List every 30s when PLAYING, slows to 60s when ONLINE/INACTIVE/OFFLINE, and resets timer on manual Poll Now', async () => {
    vi.useFakeTimers();
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    let friendPollCount = 0;
    let currentPresence: Record<string, unknown> = {
      state: 'ONLINE',
      updatedAt: 1700000000,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {},
    };

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        friendPollCount += 1;
        return new Response(
          JSON.stringify({
            status: 0,
            result: {
              friends: [
                {
                  nsaId: 'nsa-target',
                  name: 'Main Switch',
                  imageUri: 'https://cdn.example.com/main.png',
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

    const harness = createRuntimeHarness({ fetchImpl: mockFetch });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir, { targetNsaId: 'nsa-target' });

    const runtime = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;
    activeRuntimes.push(runtime);

    // Initial startup fetch ran once; target is ONLINE -> 60s adaptive interval
    expect(friendPollCount).toBe(1);
    expect(runtime.getState().polling.status).toBe('active');
    expect(runtime.getState().polling.intervalSec).toBe(60);

    // At 30s and 59s: must NOT poll yet while ONLINE
    await vi.advanceTimersByTimeAsync(59_000);
    expect(friendPollCount).toBe(1);

    // At 60s: automatic poll fires!
    await vi.advanceTimersByTimeAsync(1_000);
    expect(friendPollCount).toBe(2);
    expect(runtime.getState().polling.intervalSec).toBe(60);

    // Target switches to INACTIVE -> still 60s
    currentPresence = { state: 'INACTIVE', updatedAt: 1700000060, logoutAt: 0, platform: 'Switch', game: {} };
    await vi.advanceTimersByTimeAsync(60_000);
    expect(friendPollCount).toBe(3);
    expect(runtime.getState().polling.intervalSec).toBe(60);

    // Target starts PLAYING -> manual Poll Now triggers immediate fetch and switches schedule to 30s
    currentPresence = {
      state: 'PLAYING',
      updatedAt: 1700000140,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {
        name: 'Mario Kart World',
        imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        shopUri: 'https://ec.nintendo.com/title_detail/mkw',
        sysDescription: 'Knockout Tour',
        totalPlayTime: 9000,
        firstPlayedAt: 1600000000,
      },
    };
    await vi.advanceTimersByTimeAsync(20_000);
    expect(friendPollCount).toBe(3);

    const manualState = await harness.invoke(IPC_CHANNELS.POLL_NOW);
    expect(friendPollCount).toBe(4);
    expect(manualState.polling.intervalSec).toBe(30);
    expect(manualState.preview.syncedSecondsAgo).toBe(0);

    // 29s after manual Poll Now: must NOT fire yet (timer was reset on manual Poll Now)
    await vi.advanceTimersByTimeAsync(29_000);
    expect(friendPollCount).toBe(4);
    expect(runtime.getState().preview.syncedSecondsAgo).toBe(29);

    // At 30s after manual Poll Now: fires!
    await vi.advanceTimersByTimeAsync(1_000);
    expect(friendPollCount).toBe(5);
    expect(runtime.getState().polling.intervalSec).toBe(30);

    // Unbinding Target Profile stops background polling
    await harness.invoke(IPC_CHANNELS.SELECT_TARGET_PROFILE, null);
    expect(runtime.getState().polling.status).toBe('idle');
    expect(runtime.getState().polling.intervalSec).toBeNull();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(friendPollCount).toBe(5);
  });

  it('applies jittered exponential backoff (1m -> 2m -> 5m -> 15m cap) on HTTP 429/5xx and honors Retry-After headers', async () => {
    vi.useFakeTimers();
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    let friendPollCount = 0;
    let nextResponse: () => Response = () =>
      new Response(
        JSON.stringify({
          status: 0,
          result: {
            friends: [
              {
                nsaId: 'nsa-target',
                name: 'Main Switch',
                imageUri: null,
                presence: { state: 'ONLINE', updatedAt: 1700000000, logoutAt: 0, platform: 'Switch', game: {} },
              },
            ],
          },
        }),
        { status: 200 },
      );

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        friendPollCount += 1;
        return nextResponse();
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createRuntimeHarness({ fetchImpl: mockFetch });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir, { targetNsaId: 'nsa-target' });

    // Fix random = 0.5 first to verify exact nominal progression 1m -> 2m -> 5m -> 15m -> 15m
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);

    const runtime = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;
    activeRuntimes.push(runtime);
    expect(friendPollCount).toBe(1);

    // 1st failure: HTTP 429 -> 1m (60s)
    nextResponse = () => new Response(JSON.stringify({ error: 'rate limited' }), { status: 429 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(friendPollCount).toBe(2);
    expect(runtime.getState().polling.status).toBe('backoff');
    expect(runtime.getState().polling.consecutiveFailures).toBe(1);
    expect(runtime.getState().polling.backoffUntilMs).toBe(Date.now() + 60_000);
    expect(runtime.getState().polling.errorMessage).toMatch(/429|rate limit/i);

    // 2nd failure: HTTP 503 -> 2m (120s)
    nextResponse = () => new Response(JSON.stringify({ error: 'bad gateway' }), { status: 503 });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(friendPollCount).toBe(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(friendPollCount).toBe(3);
    expect(runtime.getState().polling.consecutiveFailures).toBe(2);
    expect(runtime.getState().polling.backoffUntilMs).toBe(Date.now() + 120_000);

    // 3rd failure: HTTP 500 -> 5m (300s)
    nextResponse = () => new Response(JSON.stringify({ error: 'internal error' }), { status: 500 });
    await vi.advanceTimersByTimeAsync(119_000);
    expect(friendPollCount).toBe(3);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(friendPollCount).toBe(4);
    expect(runtime.getState().polling.consecutiveFailures).toBe(3);
    expect(runtime.getState().polling.backoffUntilMs).toBe(Date.now() + 300_000);

    // 4th failure -> 15m cap (900s)
    await vi.advanceTimersByTimeAsync(299_000);
    expect(friendPollCount).toBe(4);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(friendPollCount).toBe(5);
    expect(runtime.getState().polling.consecutiveFailures).toBe(4);
    expect(runtime.getState().polling.backoffUntilMs).toBe(Date.now() + 900_000);

    // 5th failure -> stays capped at 15m (even if random = 1.0!)
    randomSpy.mockReturnValue(1.0);
    await vi.advanceTimersByTimeAsync(900_000);
    expect(friendPollCount).toBe(6);
    expect(runtime.getState().polling.consecutiveFailures).toBe(5);
    expect(runtime.getState().polling.backoffUntilMs).toBe(Date.now() + 900_000);

    // Verify jitter actually varies delay below cap (e.g. random=0 -> 0.85 * 15m = 765s)
    randomSpy.mockReturnValue(0);
    nextResponse = () => new Response(JSON.stringify({ error: 'rate limited' }), { status: 429 });
    await vi.advanceTimersByTimeAsync(900_000);
    expect(friendPollCount).toBe(7);
    expect(runtime.getState().polling.backoffUntilMs).toBe(Date.now() + 765_000);

    // Recovery on 200 resets failures and resumes normal 60s polling
    nextResponse = () =>
      new Response(
        JSON.stringify({
          status: 0,
          result: {
            friends: [
              {
                nsaId: 'nsa-target',
                name: 'Main Switch',
                imageUri: null,
                presence: { state: 'ONLINE', updatedAt: 1700001000, logoutAt: 0, platform: 'Switch', game: {} },
              },
            ],
          },
        }),
        { status: 200 },
      );
    await vi.advanceTimersByTimeAsync(765_000);
    expect(friendPollCount).toBe(8);
    expect(runtime.getState().polling.status).toBe('active');
    expect(runtime.getState().polling.consecutiveFailures).toBe(0);
    expect(runtime.getState().polling.backoffUntilMs).toBeNull();
    expect(runtime.getState().polling.errorMessage).toBeNull();

    // Retry-After integer seconds (180s) honored on 429
    nextResponse = () =>
      new Response(JSON.stringify({ error: 'too many requests' }), {
        status: 429,
        headers: { 'Retry-After': '180' },
      });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(friendPollCount).toBe(9);
    expect(runtime.getState().polling.backoffUntilMs).toBe(Date.now() + 180_000);
    await vi.advanceTimersByTimeAsync(179_000);
    expect(friendPollCount).toBe(9);

    // Retry-After HTTP-date (240s ahead) honored on 429
    const futureDate = new Date(Date.now() + 1_000 + 240_000).toUTCString();
    nextResponse = () =>
      new Response(JSON.stringify({ error: 'too many requests' }), {
        status: 429,
        headers: { 'Retry-After': futureDate },
      });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(friendPollCount).toBe(10);
    expect(runtime.getState().polling.backoffUntilMs).toBe(Date.now() + 240_000);
    await vi.advanceTimersByTimeAsync(239_000);
    expect(friendPollCount).toBe(10);

    nextResponse = () =>
      new Response(
        JSON.stringify({
          status: 0,
          result: {
            friends: [
              {
                nsaId: 'nsa-target',
                name: 'Main Switch',
                imageUri: null,
                presence: { state: 'ONLINE', updatedAt: 1700002000, logoutAt: 0, platform: 'Switch', game: {} },
              },
            ],
          },
        }),
        { status: 200 },
      );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(friendPollCount).toBe(11);
    expect(runtime.getState().polling.status).toBe('active');
    randomSpy.mockRestore();
  });

  it('pauses polling on transient f-provider/network errors during Coral refresh while keeping session_token, and invalidates only on invalid_grant', async () => {
    vi.useFakeTimers();
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    let friendPollCount = 0;
    let fProviderOutage = true;
    let tokenRejection: 'none' | 'invalid_grant' = 'none';
    let coralVersion = 1;

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://accounts.nintendo.com/connect/1.0.0/api/token') {
        if (tokenRejection === 'invalid_grant') {
          return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
        }
        return new Response(JSON.stringify({ id_token: 'id-t4', access_token: 'acc-t4' }), { status: 200 });
      }
      if (url === 'https://api.accounts.nintendo.com/2.0.0/users/me') {
        return new Response(
          JSON.stringify({ country: 'US', birthday: '1995-03-01', language: 'en-US', nickname: 'WatcherT4' }),
          { status: 200 },
        );
      }
      if (url === 'https://api.imink.app/config') {
        return new Response(JSON.stringify({ nso_version: '2.10.1' }), { status: 200 });
      }
      if (url === 'https://api.imink.app/f') {
        if (fProviderOutage) {
          return new Response(JSON.stringify({ error: 'upstream down' }), { status: 503 });
        }
        return new Response(JSON.stringify({ f: 'f-ok', timestamp: Date.now(), request_id: 'req-ok' }), {
          status: 200,
        });
      }
      if (url === 'https://nxapi-znca-api.fancy.org.uk/api/znca/f') {
        if (fProviderOutage) {
          throw new TypeError('Network unreachable');
        }
        return new Response(JSON.stringify({ f: 'f-fb', timestamp: Date.now(), request_id: 'req-fb' }), {
          status: 200,
        });
      }
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Account/Login') {
        coralVersion += 1;
        return new Response(
          JSON.stringify({
            status: 0,
            result: { webApiServerCredential: { accessToken: `coral-v${coralVersion}`, expiresIn: 60 } },
          }),
          { status: 200 },
        );
      }
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        friendPollCount += 1;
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

    const harness = createRuntimeHarness({ fetchImpl: mockFetch });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir, {
      targetNsaId: 'nsa-target',
      coralTokenExpiresAtMs: t0 + 30_000,
    });

    const runtime = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;
    activeRuntimes.push(runtime);

    expect(friendPollCount).toBe(1);
    expect(runtime.getState().polling.intervalSec).toBe(30);

    // At +30s, Coral token expires -> refresh hits transient f-provider + network outage -> polling pauses
    await vi.advanceTimersByTimeAsync(30_000);
    const pausedState = runtime.getState();
    expect(pausedState.auth.status).toBe('transient_error');
    expect(pausedState.auth.hasSessionToken).toBe(true);
    expect(pausedState.auth.errorMessage).toMatch(/session_token is preserved/i);
    expect(pausedState.polling.status).toBe('paused');
    expect(pausedState.polling.errorMessage).toMatch(/session_token is preserved|paused/i);
    expect(fs.existsSync(path.join(harness.dataDir, 'auth-session.vault'))).toBe(true);

    // Must stay paused without polling in background while f-provider is down
    await vi.advanceTimersByTimeAsync(300_000);
    expect(friendPollCount).toBe(1);

    // Provider recovers -> Poll Now / Retry restores Coral session & resumes 30s polling
    fProviderOutage = false;
    const recovered = await harness.invoke(IPC_CHANNELS.POLL_NOW);
    expect(recovered.auth.status).toBe('authenticated');
    expect(recovered.polling.status).toBe('active');
    expect(recovered.polling.intervalSec).toBe(30);
    expect(friendPollCount).toBe(2);

    // Next Coral expiry (60s later) rejects with genuine Nintendo invalid_grant -> invalidates Auth Session & clears Discord
    tokenRejection = 'invalid_grant';
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => {
      expect(runtime.getState().auth.status).toBe('reauth_required');
    });
    const invalidated = runtime.getState();
    expect(invalidated.auth.hasSessionToken).toBe(false);
    expect(invalidated.auth.reauthPrompt).toBe('Re-authenticate Watcher Account');
    expect(invalidated.polling.status).toBe('idle');
    expect(fs.existsSync(path.join(harness.dataDir, 'auth-session.vault'))).toBe(false);
    expect(harness.discordEvents.at(-1)).toEqual({ type: 'clear' });
  });

  it('runs Play Session & configurable Grace Period state machine: holds startedAt across brief drops, expires cleanly, and resets to 00:00 on title switch', async () => {
    vi.useFakeTimers();
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    let friendPollCount = 0;
    let currentPresence: Record<string, unknown> = {
      state: 'PLAYING',
      updatedAt: 1700000000,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {
        name: 'Mario Kart World',
        imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        shopUri: 'https://ec.nintendo.com/title_detail/mkw',
        sysDescription: 'Knockout Tour',
        totalPlayTime: 4444,
        firstPlayedAt: 1600000000,
      },
    };

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        friendPollCount += 1;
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

    const harness = createRuntimeHarness({ fetchImpl: mockFetch, discordConnected: true });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir, { targetNsaId: 'nsa-target' });

    const runtime = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;
    activeRuntimes.push(runtime);

    // Started PLAYING Game A at t0
    expect(runtime.getState().gracePeriodSec).toBe(180);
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

    // At +30s, Switch briefly sleeps / Wi-Fi drops -> reports ONLINE -> enters 3m Grace Period!
    currentPresence = {
      state: 'ONLINE',
      updatedAt: 1700000030,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {},
    };
    await vi.advanceTimersByTimeAsync(30_000);
    expect(friendPollCount).toBe(2);

    const graceStart = runtime.getState();
    expect(graceStart.preview.mode).toBe('grace');
    expect(graceStart.preview.gameName).toBe('Mario Kart World');
    expect(graceStart.preview.startedAtEpochMs).toBe(t0);
    expect(graceStart.preview.graceRemainingSec).toBe(180);
    expect(graceStart.polling.intervalSec).toBe(30); // Stays at 30s during Grace Period
    expect(harness.discordEvents.some((e) => e.type === 'clear')).toBe(false);

    // At +90s (60s into Grace Period), still ONLINE -> graceRemainingSec counts down, startedAt preserved
    await vi.advanceTimersByTimeAsync(60_000);
    expect(friendPollCount).toBe(4); // Polled at +60s and +90s (every 30s!)
    const midGrace = runtime.getState();
    expect(midGrace.preview.mode).toBe('grace');
    expect(midGrace.preview.graceRemainingSec).toBe(120);
    expect(midGrace.preview.startedAtEpochMs).toBe(t0);

    // At +120s, same title (matched via shopUri) resumes PLAYING -> returns to live with original startedAt!
    currentPresence = {
      state: 'PLAYING',
      updatedAt: 1700000120,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {
        name: 'Mario Kart World',
        imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        shopUri: 'https://ec.nintendo.com/title_detail/mkw',
        sysDescription: 'Grand Prix · 150cc',
      },
    };
    await vi.advanceTimersByTimeAsync(30_000);
    const resumed = runtime.getState();
    expect(resumed.preview.mode).toBe('live');
    expect(resumed.preview.startedAtEpochMs).toBe(t0);
    expect(resumed.preview.graceRemainingSec).toBeNull();
    expect(resumed.preview.sysDescription).toBe('Grand Prix · 150cc');

    // Switch directly to a different title (matched via shopUri || name, using name when shopUri is absent) -> immediate 00:00 reset!
    currentPresence = {
      state: 'PLAYING',
      updatedAt: 1700000150,
      logoutAt: 0,
      platform: 'Switch',
      game: {
        name: 'Splatoon 3',
        imageUri: null,
        shopUri: null,
        sysDescription: 'Turf War',
      },
    };
    await vi.advanceTimersByTimeAsync(30_000);
    const titleBStartedAt = Date.now();
    const switched = runtime.getState();
    expect(switched.preview.mode).toBe('live');
    expect(switched.preview.gameName).toBe('Splatoon 3');
    expect(switched.preview.startedAtEpochMs).toBe(titleBStartedAt);
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({
        details: 'Splatoon 3',
        startTimestampSec: Math.floor(titleBStartedAt / 1000),
      }),
    });

    // Configure Grace Period to 60s via IPC, then leave PLAYING -> expires cleanly at 60s!
    const updatedCfg = await harness.invoke(IPC_CHANNELS.SET_GRACE_PERIOD, 60);
    expect(updatedCfg.gracePeriodSec).toBe(60);

    currentPresence = { state: 'OFFLINE', updatedAt: 0, logoutAt: 1700000180, platform: null, game: {} };
    await vi.advanceTimersByTimeAsync(30_000);
    expect(runtime.getState().preview.mode).toBe('grace');
    expect(runtime.getState().preview.graceRemainingSec).toBe(60);

    await vi.advanceTimersByTimeAsync(59_000);
    expect(runtime.getState().preview.mode).toBe('grace');
    expect(runtime.getState().preview.graceRemainingSec).toBe(1);

    // At 60s -> Grace Period expires -> ends Play Session, clears Discord, slows polling to 60s!
    await vi.advanceTimersByTimeAsync(1_000);
    const expired = runtime.getState();
    expect(expired.preview.mode).toBe('idle');
    expect(expired.preview.gameName).toBeNull();
    expect(expired.preview.startedAtEpochMs).toBeNull();
    expect(expired.preview.graceRemainingSec).toBeNull();
    expect(expired.polling.intervalSec).toBe(60);
    expect(harness.discordEvents.at(-1)).toEqual({ type: 'clear' });
  });

  it('persists Play Session metadata to disk, restores original startedAt across restart within Grace Period, and clears session when target disappears from friend list', async () => {
    vi.useFakeTimers();
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    let includeTarget = true;
    let currentPresence: Record<string, unknown> = {
      state: 'PLAYING',
      updatedAt: 1700000000,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {
        name: 'Mario Kart World',
        imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        shopUri: 'https://ec.nintendo.com/title_detail/mkw',
        sysDescription: 'Knockout Tour',
        totalPlayTime: 88888,
        firstPlayedAt: 1555555555,
      },
    };

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        const friends = includeTarget
          ? [
              {
                nsaId: 'nsa-target',
                name: 'Main Switch',
                imageUri: null,
                presence: currentPresence,
              },
            ]
          : [
              {
                nsaId: 'nsa-other',
                name: 'Other Friend',
                imageUri: null,
                presence: { state: 'ONLINE', updatedAt: 1700000000, logoutAt: 0, platform: 'Switch', game: {} },
              },
            ];
        return new Response(JSON.stringify({ status: 0, result: { friends } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createRuntimeHarness({ fetchImpl: mockFetch, discordConnected: true });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir, { targetNsaId: 'nsa-target' });

    const runtime1 = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;

    expect(runtime1.getState().preview.startedAtEpochMs).toBe(t0);

    // Advance 30s -> manual Poll Now updates lastSeenPlayingAt to t0 + 30s while keeping startedAt = t0
    await vi.advanceTimersByTimeAsync(30_000);
    await harness.invoke(IPC_CHANNELS.POLL_NOW);
    const tLastSeen = t0 + 30_000;

    // Verify exact Play Session fields persisted on disk (no totalPlayTime / firstPlayedAt)
    const playSessionPath = path.join(harness.dataDir, 'play-session.json');
    expect(fs.existsSync(playSessionPath)).toBe(true);
    const persistedRaw = fs.readFileSync(playSessionPath, 'utf8');
    expect(JSON.parse(persistedRaw)).toEqual({
      targetNsaId: 'nsa-target',
      titleKey: 'https://ec.nintendo.com/title_detail/mkw',
      startedAt: t0,
      lastSeenPlayingAt: tLastSeen,
    });
    expect(persistedRaw).not.toContain('totalPlayTime');
    expect(persistedRaw).not.toContain('firstPlayedAt');

    // Simulate app quit and relaunch 2 minutes after lastSeenPlayingAt (within 3m Grace Period!)
    runtime1.quit();
    const tRestartWithinGrace = tLastSeen + 120_000;
    vi.setSystemTime(tRestartWithinGrace);

    const runtime2 = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;

    // Restores original startedAt (t0) and publishes preserved startTimestampSec to Discord
    expect(runtime2.getState().preview.mode).toBe('live');
    expect(runtime2.getState().preview.startedAtEpochMs).toBe(t0);
    expect(harness.discordEvents.at(-1)).toEqual({
      type: 'set',
      activity: expect.objectContaining({
        details: 'Mario Kart World',
        startTimestampSec: Math.floor(t0 / 1000),
      }),
    });

    // Quit and relaunch 4 minutes after lastSeenPlayingAt (beyond 3m Grace Period!) -> starts fresh at 00:00
    runtime2.quit();
    const tRestartExpired = tRestartWithinGrace + 240_000;
    vi.setSystemTime(tRestartExpired);

    const runtime3 = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;
    activeRuntimes.push(runtime3);

    expect(runtime3.getState().preview.mode).toBe('live');
    expect(runtime3.getState().preview.startedAtEpochMs).toBe(tRestartExpired);

    // Target Profile disappears from /v3/Friend/List -> ends Play Session, deletes disk session, clears Discord, flags notFoundOnFriendList
    includeTarget = false;
    const missingState = await harness.invoke(IPC_CHANNELS.POLL_NOW);
    expect(missingState.target.notFoundOnFriendList).toBe(true);
    expect(missingState.target.profile).toBeNull();
    expect(missingState.preview.mode).toBe('idle');
    expect(missingState.preview.startedAtEpochMs).toBeNull();
    expect(missingState.preview.outgoingDiscordPayload).toBeNull();
    expect(fs.existsSync(playSessionPath)).toBe(false);
    expect(harness.discordEvents.at(-1)).toEqual({ type: 'clear' });
  });

  it('persists custom Grace Period across restart and restores startedAt across a brief ONLINE blip on relaunch within Grace Period', async () => {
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

    const harness = createRuntimeHarness({ fetchImpl: mockFetch, discordConnected: true });
    tempDirs.push(harness.dataDir);
    seedAuthenticatedVault(harness.dataDir, { targetNsaId: 'nsa-target' });

    const runtime1 = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;

    // Set custom Grace Period = 60s
    await harness.invoke(IPC_CHANNELS.SET_GRACE_PERIOD, 60);
    expect(runtime1.getState().gracePeriodSec).toBe(60);
    expect(runtime1.getState().preview.startedAtEpochMs).toBe(t0);

    // Relaunch 40s later while briefly ONLINE (within custom 60s Grace Period), then resume PLAYING at +50s
    runtime1.quit();
    currentPresence = { state: 'ONLINE', updatedAt: 1700000040, logoutAt: 0, platform: 'Switch 2', game: {} };
    vi.setSystemTime(t0 + 40_000);

    const runtime2 = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;

    expect(runtime2.getState().gracePeriodSec).toBe(60);
    expect(runtime2.getState().polling.intervalSec).toBe(30);

    // Next poll at +30s would be +70s (> 60s custom grace!), so test manual Poll Now at +50s (< 60s) -> restores t0!
    currentPresence = {
      state: 'PLAYING',
      updatedAt: 1700000050,
      logoutAt: 0,
      platform: 'Switch 2',
      game: {
        name: 'Mario Kart World',
        shopUri: 'https://ec.nintendo.com/title_detail/mkw',
        sysDescription: 'Knockout Tour',
      },
    };
    await vi.advanceTimersByTimeAsync(10_000);
    const resumed = await harness.invoke(IPC_CHANNELS.POLL_NOW);
    expect(resumed.preview.mode).toBe('live');
    expect(resumed.preview.startedAtEpochMs).toBe(t0);

    // Relaunch 65s after lastSeenPlayingAt (> 60s custom Grace Period!) -> does NOT restore t0
    const lastSeen = t0 + 50_000;
    runtime2.quit();
    vi.setSystemTime(lastSeen + 65_000);

    const runtime3 = (await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    }))!;
    activeRuntimes.push(runtime3);

    expect(runtime3.getState().gracePeriodSec).toBe(60);
    expect(runtime3.getState().preview.startedAtEpochMs).toBe(lastSeen + 65_000);
  });
});
