import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRuntime } from '../../src/main/appRuntime';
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
  nowMs?: number;
  fetchImpl: typeof globalThis.fetch;
}) {
  const dataDir = options.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'nxrpc-ticket03-'));
  let nowMs = options.nowMs ?? 1_700_000_000_000;
  let discordConnected = options.discordConnected ?? false;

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
    now: () => nowMs,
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
    setNowMs: (next: number) => {
      nowMs = next;
    },
    setDiscordConnected: (next: boolean) => {
      discordConnected = next;
    },
    invoke,
  };
}

const tempDirs: string[] = [];

function createAuthenticatedMockFetch(options: {
  getFriendsResponse: () => Response | Promise<Response>;
  onCoralLogin?: () => string;
}): typeof globalThis.fetch {
  return vi.fn(async (input) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/api/session_token')) {
      return new Response(JSON.stringify({ session_token: 'sess-t3' }), { status: 200 });
    }
    if (url.endsWith('/api/token')) {
      return new Response(JSON.stringify({ id_token: 'id-t3', access_token: 'acc-t3' }), { status: 200 });
    }
    if (url.endsWith('/users/me')) {
      return new Response(
        JSON.stringify({ country: 'US', birthday: '1995-03-01', language: 'en-US', nickname: 'WatcherT3' }),
        { status: 200 },
      );
    }
    if (url === 'https://api.imink.app/config') {
      return new Response(JSON.stringify({ nso_version: '2.10.1' }), { status: 200 });
    }
    if (url === 'https://api.imink.app/f') {
      return new Response(JSON.stringify({ f: 'f-t3', timestamp: 1700000001000, request_id: 'req-t3' }), {
        status: 200,
      });
    }
    if (url.endsWith('/v3/Account/Login')) {
      const token = options.onCoralLogin?.() ?? 'coral-token-t3';
      return new Response(
        JSON.stringify({
          status: 0,
          result: { webApiServerCredential: { accessToken: token, expiresIn: 7200 } },
        }),
        { status: 200 },
      );
    }
    if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
      return options.getFriendsResponse();
    }
    return new Response('{}', { status: 404 });
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Ticket 03: Sanitized Friend Picker & Target Profile binding (Main seam)', () => {
  it('fetches /v3/Friend/List after Watcher Account login and strips totalPlayTime and firstPlayedAt before IPC or disk', async () => {
    let friendListRequest: { url: string; headers: Record<string, string>; body: string | null } | null = null;

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/session_token')) {
        return new Response(JSON.stringify({ session_token: 'sess-t3' }), { status: 200 });
      }
      if (url.endsWith('/api/token')) {
        return new Response(JSON.stringify({ id_token: 'id-t3', access_token: 'acc-t3' }), { status: 200 });
      }
      if (url.endsWith('/users/me')) {
        return new Response(
          JSON.stringify({ country: 'US', birthday: '1995-03-01', language: 'en-US', nickname: 'WatcherT3' }),
          { status: 200 },
        );
      }
      if (url === 'https://api.imink.app/config') {
        return new Response(JSON.stringify({ nso_version: '2.10.1' }), { status: 200 });
      }
      if (url === 'https://api.imink.app/f') {
        return new Response(JSON.stringify({ f: 'f-t3', timestamp: 1700000001000, request_id: 'req-t3' }), {
          status: 200,
        });
      }
      if (url.endsWith('/v3/Account/Login')) {
        return new Response(
          JSON.stringify({
            status: 0,
            result: { webApiServerCredential: { accessToken: 'coral-token-t3', expiresIn: 7200 } },
          }),
          { status: 200 },
        );
      }
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        friendListRequest = {
          url,
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          body: typeof init?.body === 'string' ? init.body : null,
        };
        return new Response(
          JSON.stringify({
            status: 0,
            result: {
              friends: [
                {
                  nsaId: 'nsa-alex-01',
                  name: 'Alex Switch',
                  imageUri: 'https://cdn.example.com/avatars/alex.png',
                  isFavoriteFriend: true,
                  presence: {
                    state: 'PLAYING',
                    updatedAt: 1700000000,
                    logoutAt: 0,
                    platform: 'Switch 2',
                    totalPlayTime: 77777,
                    game: {
                      name: 'Mario Kart World',
                      imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
                      shopUri: 'https://ec.nintendo.com/title_detail/mkw',
                      sysDescription: 'Online Knockout Tour · 24 Players',
                      totalPlayTime: 91234,
                      firstPlayedAt: 1612345678,
                    },
                  },
                },
                {
                  nsaId: 'nsa-sam-02',
                  name: 'Sam Handheld',
                  imageUri: 'https://cdn.example.com/avatars/sam.png',
                  presence: {
                    state: 'ONLINE',
                    updatedAt: 1699999500,
                    logoutAt: 0,
                    platform: 'Switch',
                    game: {},
                    firstPlayedAt: 1599999999,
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

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    });

    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const stateNonce = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    const authedState = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      `npf71b963c1b7b6d119://auth#session_token_code=code-t3&state=${encodeURIComponent(stateNonce)}`,
    );

    expect(friendListRequest).toEqual({
      url: 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List',
      headers: expect.objectContaining({
        authorization: 'Bearer coral-token-t3',
        'x-platform': 'Android',
        'x-productversion': '2.10.1',
        'content-type': 'application/json; charset=utf-8',
      }),
      body: '{}',
    });

    expect(authedState.friends.status).toBe('loaded');
    expect(authedState.friends.items).toEqual([
      {
        nsaId: 'nsa-alex-01',
        name: 'Alex Switch',
        imageUri: 'https://cdn.example.com/avatars/alex.png',
        presence: {
          state: 'PLAYING',
          updatedAt: 1700000000,
          logoutAt: 0,
          platform: 'Switch 2',
          game: {
            name: 'Mario Kart World',
            imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
            shopUri: 'https://ec.nintendo.com/title_detail/mkw',
            sysDescription: 'Online Knockout Tour · 24 Players',
          },
        },
      },
      {
        nsaId: 'nsa-sam-02',
        name: 'Sam Handheld',
        imageUri: 'https://cdn.example.com/avatars/sam.png',
        presence: {
          state: 'ONLINE',
          updatedAt: 1699999500,
          logoutAt: 0,
          platform: 'Switch',
          game: null,
        },
      },
    ]);

    const serializedState = JSON.stringify(authedState);
    expect(serializedState).not.toContain('totalPlayTime');
    expect(serializedState).not.toContain('firstPlayedAt');
    expect(serializedState).not.toContain('91234');
    expect(serializedState).not.toContain('77777');
    expect(serializedState).not.toContain('1612345678');
    expect(serializedState).not.toContain('1599999999');
    expect(serializedState).not.toContain('isFavoriteFriend');

    for (const fileName of fs.readdirSync(harness.dataDir)) {
      const content = fs.readFileSync(path.join(harness.dataDir, fileName), 'utf8');
      expect(content).not.toContain('totalPlayTime');
      expect(content).not.toContain('firstPlayedAt');
      expect(content).not.toContain('91234');
      expect(content).not.toContain('1612345678');
    }
  });

  it('supports empty friend list followed by Refresh, handles transient errors without dropping auth, and refreshes expired Coral tokens', async () => {
    let phase: 'empty' | 'error' | 'expired_once' | 'populated' = 'empty';
    let coralVersion = 1;
    let friendListAuthHeaders: string[] = [];

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List') {
        const authHeader = new Headers(init?.headers).get('authorization') ?? '';
        friendListAuthHeaders.push(authHeader);

        if (phase === 'empty') {
          return new Response(JSON.stringify({ status: 0, result: { friends: [] } }), { status: 200 });
        }
        if (phase === 'error') {
          return new Response(JSON.stringify({ error: 'temporary outage' }), { status: 500 });
        }
        if (phase === 'expired_once') {
          phase = 'populated';
          return new Response(JSON.stringify({ status: 9404, errorMessage: 'expired' }), { status: 401 });
        }
        return new Response(
          JSON.stringify({
            status: 0,
            result: {
              friends: [
                {
                  nsaId: 'nsa-new-01',
                  name: 'New Friend',
                  imageUri: null,
                  presence: {
                    state: 'INACTIVE',
                    updatedAt: 1700000100,
                    logoutAt: 0,
                    platform: 'Switch',
                    game: {
                      name: 'Splatoon 3',
                      totalPlayTime: 555,
                      firstPlayedAt: 1650000000,
                    },
                  },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return createAuthenticatedMockFetch({
        onCoralLogin: () => `coral-v${coralVersion++}`,
        getFriendsResponse: () => new Response('{}', { status: 500 }),
      })(input, init);
    });

    const harness = createRuntimeHarness({ fetchImpl: mockFetch });
    tempDirs.push(harness.dataDir);

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    });

    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const stateNonce = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    const afterLogin = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      `npf71b963c1b7b6d119://auth#session_token_code=code-empty&state=${encodeURIComponent(stateNonce)}`,
    );

    expect(afterLogin.auth.status).toBe('authenticated');
    expect(afterLogin.friends.status).toBe('loaded');
    expect(afterLogin.friends.items).toEqual([]);

    // Transient 500 keeps auth intact and surfaces error on friends state
    phase = 'error';
    const errored = await harness.invoke(IPC_CHANNELS.REFRESH_FRIEND_LIST);
    expect(errored.auth.status).toBe('authenticated');
    expect(errored.friends.status).toBe('error');
    expect(errored.friends.errorMessage).toMatch(/500|failed/i);

    // 401 / Coral 9404 refreshes Coral session and retries /v3/Friend/List once seamlessly
    phase = 'expired_once';
    const refreshed = await harness.invoke(IPC_CHANNELS.REFRESH_FRIEND_LIST);
    expect(refreshed.auth.status).toBe('authenticated');
    expect(refreshed.friends.status).toBe('loaded');
    expect(refreshed.friends.items).toHaveLength(1);
    expect(refreshed.friends.items[0]!.name).toBe('New Friend');
    expect(friendListAuthHeaders.slice(-2)).toEqual(['Bearer coral-v1', 'Bearer coral-v2']);
    expect(JSON.stringify(refreshed)).not.toContain('totalPlayTime');
    expect(JSON.stringify(refreshed)).not.toContain('firstPlayedAt');
  });

  it('persists only targetNsaId on selection, starts Play Session + Discord activity, restores binding on restart, and handles missing target on friend list', async () => {
    let friendsPayload: unknown[] = [
      {
        nsaId: 'nsa-target-1',
        name: 'My Main Switch',
        imageUri: 'https://cdn.example.com/avatars/main.png',
        presence: {
          state: 'PLAYING',
          updatedAt: 1700000000,
          logoutAt: 0,
          platform: 'Switch 2',
          game: {
            name: 'Mario Kart World',
            imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
            shopUri: 'https://ec.nintendo.com/title_detail/mkw',
            sysDescription: 'Online Knockout Tour · 24 Players',
            totalPlayTime: 123456,
            firstPlayedAt: 1500000000,
          },
        },
      },
      {
        nsaId: 'nsa-other-2',
        name: 'Other Friend',
        imageUri: null,
        presence: { state: 'OFFLINE', updatedAt: 0, logoutAt: 1699990000, platform: null, game: {} },
      },
    ];

    const mockFetch = createAuthenticatedMockFetch({
      getFriendsResponse: () =>
        new Response(JSON.stringify({ status: 0, result: { friends: friendsPayload } }), { status: 200 }),
    });

    const harness = createRuntimeHarness({
      fetchImpl: mockFetch,
      discordConnected: true,
      nowMs: 1_700_000_000_000,
    });
    tempDirs.push(harness.dataDir);

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    });

    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const st = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      `npf71b963c1b7b6d119://auth#session_token_code=code-bind&state=${encodeURIComponent(st)}`,
    );

    const selected = await harness.invoke(IPC_CHANNELS.SELECT_TARGET_PROFILE, 'nsa-target-1');
    expect(selected.target.selectedNsaId).toBe('nsa-target-1');
    expect(selected.target.profile?.name).toBe('My Main Switch');
    expect(selected.target.notFoundOnFriendList).toBe(false);
    expect(selected.target.snapshot).toEqual({
      targetNsaId: 'nsa-target-1',
      targetName: 'My Main Switch',
      targetImageUri: 'https://cdn.example.com/avatars/main.png',
      state: 'PLAYING',
      platform: 'Switch 2',
      game: {
        name: 'Mario Kart World',
        imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
        shopUri: 'https://ec.nintendo.com/title_detail/mkw',
        sysDescription: 'Online Knockout Tour · 24 Players',
      },
      updatedAt: 1700000000,
      logoutAt: 0,
      syncedAtMs: 1_700_000_000_000,
    });
    expect(selected.preview.mode).toBe('live');
    expect(selected.preview.targetName).toBe('My Main Switch');
    expect(selected.preview.gameName).toBe('Mario Kart World');
    expect(selected.preview.startedAtEpochMs).toBe(1_700_000_000_000);
    expect(harness.discordEvents).toEqual([
      {
        type: 'set',
        activity: {
          details: 'Mario Kart World',
          state: 'Online Knockout Tour · 24 Players',
          largeImageKey: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
          largeImageText: 'Mario Kart World',
          smallImageKey: 'badge_switch_2',
          smallImageText: 'Nintendo Switch 2',
          startTimestampSec: 1_700_000_000,
        },
      },
    ]);

    // Verify ONLY nsaId is persisted on disk (no friend names, avatars, games, or playtime metadata)
    const settingsRaw = fs.readFileSync(path.join(harness.dataDir, 'settings.json'), 'utf8');
    expect(JSON.parse(settingsRaw)).toEqual({
      fProviderCustomUrl: null,
      targetNsaId: 'nsa-target-1',
    });
    expect(settingsRaw).not.toContain('My Main Switch');
    expect(settingsRaw).not.toContain('Mario Kart World');
    expect(settingsRaw).not.toContain('totalPlayTime');
    expect(settingsRaw).not.toContain('firstPlayedAt');

    // Refreshing 30s later while still playing same title preserves startedAtEpochMs
    harness.setNowMs(1_700_000_030_000);
    const polled = await harness.invoke(IPC_CHANNELS.POLL_NOW);
    expect(polled.preview.startedAtEpochMs).toBe(1_700_000_000_000);

    // Simulated restart restores persisted targetNsaId and binds Target Profile automatically
    const restarted = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    });
    const restartedState = restarted!.getState();
    expect(restartedState.target.selectedNsaId).toBe('nsa-target-1');
    expect(restartedState.target.profile?.name).toBe('My Main Switch');
    expect(restartedState.preview.targetName).toBe('My Main Switch');
    expect(restartedState.preview.gameName).toBe('Mario Kart World');

    // Target Profile unfriended / missing from /v3/Friend/List clears Discord activity & resets session
    friendsPayload = [friendsPayload[1]!];
    const missing = await harness.invoke(IPC_CHANNELS.REFRESH_FRIEND_LIST);
    expect(missing.target.selectedNsaId).toBe('nsa-target-1');
    expect(missing.target.profile).toBeNull();
    expect(missing.target.notFoundOnFriendList).toBe(true);
    expect(missing.preview.mode).toBe('idle');
    expect(missing.preview.startedAtEpochMs).toBeNull();
    expect(missing.preview.outgoingDiscordPayload).toBeNull();
    expect(harness.discordEvents.at(-1)).toEqual({ type: 'clear' });
  });

  it('switching Target Profile immediately ends active Play Session, calls clearActivity, and resets local timer state', async () => {
    const friendsPayload = [
      {
        nsaId: 'nsa-friend-a',
        name: 'Friend A',
        imageUri: 'https://cdn.example.com/a.png',
        presence: {
          state: 'PLAYING',
          updatedAt: 1700000000,
          logoutAt: 0,
          platform: 'Switch 2',
          game: {
            name: 'Mario Kart World',
            imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
            shopUri: 'https://ec.nintendo.com/title_detail/mkw',
            sysDescription: 'Knockout Tour',
            totalPlayTime: 5000,
            firstPlayedAt: 1600000000,
          },
        },
      },
      {
        nsaId: 'nsa-friend-b',
        name: 'Friend B',
        imageUri: 'https://cdn.example.com/b.png',
        presence: {
          state: 'PLAYING',
          updatedAt: 1700000600,
          logoutAt: 0,
          platform: 'Switch',
          game: {
            name: 'Mario Kart World',
            imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
            shopUri: 'https://ec.nintendo.com/title_detail/mkw',
            sysDescription: 'Grand Prix',
            totalPlayTime: 2500,
            firstPlayedAt: 1640000000,
          },
        },
      },
      {
        nsaId: 'nsa-friend-c',
        name: 'Friend C',
        imageUri: null,
        presence: {
          state: 'ONLINE',
          updatedAt: 1700000900,
          logoutAt: 0,
          platform: 'Switch',
          game: {},
        },
      },
    ];

    const mockFetch = createAuthenticatedMockFetch({
      getFriendsResponse: () =>
        new Response(JSON.stringify({ status: 0, result: { friends: friendsPayload } }), { status: 200 }),
    });

    const t0 = 1_700_000_000_000;
    const t1 = 1_700_000_120_000;
    const t2 = 1_700_000_600_000;
    const t3 = 1_700_000_900_000;

    const harness = createRuntimeHarness({
      fetchImpl: mockFetch,
      discordConnected: true,
      nowMs: t0,
    });
    tempDirs.push(harness.dataDir);

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: mockFetch,
      discordTransport: harness.discordTransport,
    });

    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const st = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      `npf71b963c1b7b6d119://auth#session_token_code=code-sw&state=${encodeURIComponent(st)}`,
    );

    const first = await harness.invoke(IPC_CHANNELS.SELECT_TARGET_PROFILE, 'nsa-friend-a');
    expect(first.preview.startedAtEpochMs).toBe(t0);
    expect(harness.discordEvents).toHaveLength(1);

    // Selecting the already-active Target Profile again must not reset Play Session or clear Discord
    harness.setNowMs(t1);
    const reselected = await harness.invoke(IPC_CHANNELS.SELECT_TARGET_PROFILE, 'nsa-friend-a');
    expect(reselected.preview.startedAtEpochMs).toBe(t0);
    expect(harness.discordEvents).toHaveLength(1);

    // Switching from Friend A -> Friend B (even playing the same title) clears Discord first and resets timer to t2
    harness.setNowMs(t2);
    const switchedToPlaying = await harness.invoke(IPC_CHANNELS.SELECT_TARGET_PROFILE, 'nsa-friend-b');
    expect(switchedToPlaying.target.selectedNsaId).toBe('nsa-friend-b');
    expect(switchedToPlaying.preview.targetName).toBe('Friend B');
    expect(switchedToPlaying.preview.startedAtEpochMs).toBe(t2);
    expect(harness.discordEvents.slice(1)).toEqual([
      { type: 'clear' },
      {
        type: 'set',
        activity: {
          details: 'Mario Kart World',
          state: 'Grand Prix',
          largeImageKey: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
          largeImageText: 'Mario Kart World',
          smallImageKey: 'badge_switch',
          smallImageText: 'Nintendo Switch',
          startTimestampSec: Math.floor(t2 / 1000),
        },
      },
    ]);

    // Switching from Friend B -> Friend C (idle/online) ends Play Session, clears Discord, and resets timer to null
    harness.setNowMs(t3);
    const switchedToIdle = await harness.invoke(IPC_CHANNELS.SELECT_TARGET_PROFILE, 'nsa-friend-c');
    expect(switchedToIdle.target.selectedNsaId).toBe('nsa-friend-c');
    expect(switchedToIdle.preview.targetName).toBe('Friend C');
    expect(switchedToIdle.preview.mode).toBe('idle');
    expect(switchedToIdle.preview.gameName).toBeNull();
    expect(switchedToIdle.preview.startedAtEpochMs).toBeNull();
    expect(switchedToIdle.preview.outgoingDiscordPayload).toBeNull();
    expect(harness.discordEvents.at(-1)).toEqual({ type: 'clear' });

    const persisted = JSON.parse(fs.readFileSync(path.join(harness.dataDir, 'settings.json'), 'utf8'));
    expect(persisted.targetNsaId).toBe('nsa-friend-c');
  });
});
