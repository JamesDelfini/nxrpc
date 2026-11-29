import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRuntime } from '../../src/main/appRuntime';
import type { DiscordTransport } from '../../src/main/discordTransport';
import type {
  ElectronHost,
  HostImage,
  HostOAuthWindow,
  HostTray,
  HostWindow,
  HostWindowOptions,
  OAuthNavigationEvent,
  OAuthWindowOptions,
  Rectangle,
} from '../../src/main/electronHost';
import { IPC_CHANNELS } from '../../src/shared/ipc';
import type { AppShellState } from '../../src/shared/types';

function createTestHarness(options: {
  dataDir?: string;
  encryptionAvailable?: boolean;
  shouldReEncrypt?: boolean;
  decryptError?: Error | null;
  discordConnected?: boolean;
  fetchImpl?: typeof globalThis.fetch;
} = {}) {
  const dataDir = options.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'nxrpc-ticket02-'));
  let encryptionAvailable = options.encryptionAvailable ?? true;
  let shouldReEncrypt = options.shouldReEncrypt ?? false;
  let decryptError = options.decryptError ?? null;
  let discordConnected = options.discordConnected ?? false;

  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const openedExternalUrls: string[] = [];
  const clearedPartitions: string[] = [];
  const encryptCalls: string[] = [];
  const decryptCalls: Buffer[] = [];
  let clearActivityCount = 0;

  interface FakeOAuthWinRecord {
    options: OAuthWindowOptions;
    loadedUrls: string[];
    destroyed: boolean;
    closed: boolean;
    focusCount: number;
    emitRedirect: (url: string) => { prevented: boolean };
    emitNavigate: (url: string) => { prevented: boolean };
    emitUserClose: () => void;
  }

  const oauthWindows: FakeOAuthWinRecord[] = [];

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
    createOAuthWindow: (winOpts: OAuthWindowOptions): HostOAuthWindow => {
      const redirectListeners: Array<(event: OAuthNavigationEvent) => void> = [];
      const navigateListeners: Array<(event: OAuthNavigationEvent) => void> = [];
      const closedListeners: Array<() => void> = [];
      const record: FakeOAuthWinRecord = {
        options: winOpts,
        loadedUrls: [],
        destroyed: false,
        closed: false,
        focusCount: 0,
        emitRedirect: (url: string) => {
          let prevented = false;
          for (const fn of redirectListeners) {
            fn({ url, preventDefault: () => (prevented = true) });
          }
          return { prevented };
        },
        emitNavigate: (url: string) => {
          let prevented = false;
          for (const fn of navigateListeners) {
            fn({ url, preventDefault: () => (prevented = true) });
          }
          return { prevented };
        },
        emitUserClose: () => {
          record.closed = true;
          record.destroyed = true;
          for (const fn of closedListeners) fn();
        },
      };
      oauthWindows.push(record);
      return {
        loadURL: async (url) => {
          record.loadedUrls.push(url);
        },
        focus: () => {
          record.focusCount += 1;
        },
        close: () => {
          record.closed = true;
          record.destroyed = true;
          for (const fn of closedListeners) fn();
        },
        destroy: () => {
          record.destroyed = true;
        },
        isDestroyed: () => record.destroyed,
        onWillRedirect: (fn) => redirectListeners.push(fn),
        onWillNavigate: (fn) => navigateListeners.push(fn),
        onClosed: (fn) => closedListeners.push(fn),
      };
    },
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
    clearPartitionStorage: async (partition) => {
      clearedPartitions.push(partition);
    },
    safeStorage: {
      isAsyncEncryptionAvailable: async () => encryptionAvailable,
      encryptStringAsync: async (plainText) => {
        encryptCalls.push(plainText);
        return Buffer.from(`enc-v1:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8');
      },
      decryptStringAsync: async (encrypted) => {
        decryptCalls.push(encrypted);
        if (decryptError) {
          throw decryptError;
        }
        const raw = encrypted.toString('utf8');
        if (!raw.startsWith('enc-v1:')) {
          throw new Error('Invalid encrypted blob');
        }
        const plainText = Buffer.from(raw.slice('enc-v1:'.length), 'base64').toString('utf8');
        return {
          result: plainText,
          shouldReEncrypt,
        };
      },
    },
    now: () => 1_700_000_000_000,
  };

  const discordTransport: DiscordTransport = {
    isConnected: () => discordConnected,
    clearActivity: async () => {
      clearActivityCount += 1;
    },
  };

  const invoke = async <T = AppShellState>(channel: string, ...args: unknown[]): Promise<T> => {
    const handler = ipcHandlers.get(channel);
    if (!handler) {
      throw new Error(`No IPC handler registered for ${channel}`);
    }
    return (await handler({}, ...args)) as T;
  };

  return {
    dataDir,
    host,
    discordTransport,
    oauthWindows,
    openedExternalUrls,
    clearedPartitions,
    encryptCalls,
    decryptCalls,
    getClearActivityCount: () => clearActivityCount,
    setEncryptionAvailable: (next: boolean) => {
      encryptionAvailable = next;
    },
    setShouldReEncrypt: (next: boolean) => {
      shouldReEncrypt = next;
    },
    setDecryptError: (err: Error | null) => {
      decryptError = err;
    },
    setDiscordConnected: (next: boolean) => {
      discordConnected = next;
    },
    fetchImpl: options.fetchImpl ?? vi.fn(async () => new Response('{}', { status: 500 })),
    invoke,
  };
}

const tempDirsToClean: string[] = [];

function createNintendoMockFetch(options: {
  sessionToken?: string;
  country?: string;
  language?: string;
  onTokenRequest?: () => Response | null;
  onFRequest?: (url: string, init?: RequestInit) => Response | null;
} = {}): typeof globalThis.fetch {
  return vi.fn(async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/api/session_token')) {
      return new Response(JSON.stringify({ session_token: options.sessionToken ?? 'sess-default' }), {
        status: 200,
      });
    }
    if (url.endsWith('/api/token')) {
      const override = options.onTokenRequest?.();
      if (override) return override;
      return new Response(JSON.stringify({ id_token: 'id-default', access_token: 'acc-default' }), {
        status: 200,
      });
    }
    if (url.endsWith('/users/me')) {
      return new Response(
        JSON.stringify({
          country: options.country ?? 'US',
          birthday: '2000-01-01',
          language: options.language ?? 'en-US',
        }),
        { status: 200 },
      );
    }
    if (url === 'https://api.imink.app/config') {
      return new Response(JSON.stringify({ nso_version: '2.10.1' }), { status: 200 });
    }
    if (url === 'https://api.imink.app/f' || url === 'https://nxapi-znca-api.fancy.org.uk/api/znca/f') {
      const override = options.onFRequest?.(url, init);
      if (override) return override;
      return new Response(JSON.stringify({ f: 'f-default', timestamp: 1700000002000, request_id: 'req-def' }), {
        status: 200,
      });
    }
    if (url.endsWith('/v3/Account/Login')) {
      return new Response(
        JSON.stringify({ status: 0, result: { webApiServerCredential: { accessToken: 'coral-default' } } }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 404 });
  });
}

afterEach(() => {
  for (const dir of tempDirsToClean.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Watcher Account OAuth, f-provider, and safeStorage vault', () => {
  it('refuses plaintext token fallback when async safeStorage encryption is unavailable', async () => {
    const harness = createTestHarness({ encryptionAvailable: false });
    tempDirsToClean.push(harness.dataDir);

    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    const state = runtime!.getState();
    expect(state.auth.status).toBe('vault_unavailable');
    expect(state.auth.errorMessage).toMatch(/encryption|keychain/i);

    const afterAttempt = await harness.invoke(IPC_CHANNELS.START_OAUTH_WINDOW);
    expect(afterAttempt.auth.status).toBe('vault_unavailable');
    expect(harness.oauthWindows).toHaveLength(0);
    expect(fs.existsSync(path.join(harness.dataDir, 'auth-session.vault'))).toBe(false);
  });

  it('restores an encrypted Auth Session and transparently re-encrypts on safeStorage key rotation', async () => {
    const harness = createTestHarness({ shouldReEncrypt: true });
    tempDirsToClean.push(harness.dataDir);

    const legacyBlob = Buffer.from(
      `enc-v1:${Buffer.from(
        JSON.stringify({
          sessionToken: 'secret-session-token-123',
          coralAccessToken: 'coral-token-abc',
          coralTokenExpiresAtMs: 1_700_005_000_000,
          activeFProvider: 'imink',
          watcherAccount: { country: 'US', language: 'en-US', displayName: 'Watcher' },
        }),
        'utf8',
      ).toString('base64')}`,
      'utf8',
    );
    const vaultPath = path.join(harness.dataDir, 'auth-session.vault');
    fs.writeFileSync(vaultPath, legacyBlob);

    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    const state = runtime!.getState();
    expect(state.auth.status).toBe('authenticated');
    expect(state.auth.hasSessionToken).toBe(true);
    expect(state.auth.watcherAccount).toEqual({
      country: 'US',
      language: 'en-US',
      displayName: 'Watcher',
    });
    expect(JSON.stringify(state)).not.toContain('secret-session-token-123');
    expect(JSON.stringify(state)).not.toContain('coral-token-abc');
    expect(harness.decryptCalls).toHaveLength(1);
    expect(harness.encryptCalls).toHaveLength(1);
    expect(fs.readFileSync(vaultPath, 'utf8')).not.toContain('secret-session-token-123');
  });

  it('surfaces "Re-authenticate Watcher Account" on Keychain decryption failure without looping', async () => {
    const harness = createTestHarness({
      decryptError: new Error('OSStatus -25308 errSecInteractionNotAllowed'),
    });
    tempDirsToClean.push(harness.dataDir);
    fs.writeFileSync(path.join(harness.dataDir, 'auth-session.vault'), Buffer.from('corrupt-blob'));

    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    const state = runtime!.getState();
    expect(state.auth.status).toBe('reauth_required');
    expect(state.auth.reauthPrompt).toBe('Re-authenticate Watcher Account');
    expect(state.auth.hasSessionToken).toBe(false);
    expect(harness.decryptCalls).toHaveLength(1);
  });

  it('completes primary OAuth PKCE via isolated BrowserWindow will-redirect, imink f provider, Coral Login, and vault restart', async () => {
    const httpCalls: Array<{ url: string; method: string; headers: Record<string, string>; body: string | null }> = [];
    let capturedVerifier: string | null = null;

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body = typeof init?.body === 'string' ? init.body : null;
      httpCalls.push({ url, method, headers, body });

      if (url === 'https://accounts.nintendo.com/connect/1.0.0/api/session_token') {
        const parsed = JSON.parse(body!) as Record<string, string>;
        capturedVerifier = parsed.session_token_code_verifier ?? null;
        expect(parsed.client_id).toBe('71b963c1b7b6d119');
        expect(parsed.session_token_code).toBe('code-redirect-123');
        return new Response(JSON.stringify({ session_token: 'nintendo-session-token-xyz' }), { status: 200 });
      }
      if (url === 'https://accounts.nintendo.com/connect/1.0.0/api/token') {
        const parsed = JSON.parse(body!) as Record<string, string>;
        expect(parsed.session_token).toBe('nintendo-session-token-xyz');
        return new Response(
          JSON.stringify({ id_token: 'short-lived-id-jwt', access_token: 'na-access-token' }),
          { status: 200 },
        );
      }
      if (url === 'https://api.accounts.nintendo.com/2.0.0/users/me') {
        expect(headers.authorization).toBe('Bearer na-access-token');
        return new Response(
          JSON.stringify({ country: 'US', birthday: '1999-05-15', language: 'en-US', nickname: 'WatcherTwo' }),
          { status: 200 },
        );
      }
      if (url === 'https://api.imink.app/config') {
        return new Response(JSON.stringify({ nso_version: '2.10.1' }), { status: 200 });
      }
      if (url === 'https://api.imink.app/f') {
        expect(body).not.toContain('nintendo-session-token-xyz');
        expect(body).not.toContain('na-access-token');
        expect(JSON.parse(body!)).toEqual({ token: 'short-lived-id-jwt', hash_method: 1 });
        expect(headers['user-agent']).toMatch(/^nxrpc\//);
        return new Response(
          JSON.stringify({ f: 'imink-f-hash', timestamp: 1700000001000, request_id: 'req-imink-1' }),
          { status: 200 },
        );
      }
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v3/Account/Login') {
        expect(headers['x-productversion']).toBe('2.10.1');
        expect(headers['user-agent']).toContain('com.nintendo.znca/2.10.1');
        const parsed = JSON.parse(body!) as { parameter: Record<string, unknown> };
        expect(parsed.parameter).toEqual({
          naIdToken: 'short-lived-id-jwt',
          naBirthday: '1999-05-15',
          naCountry: 'US',
          language: 'en-US',
          timestamp: 1700000001000,
          requestId: 'req-imink-1',
          f: 'imink-f-hash',
        });
        return new Response(
          JSON.stringify({
            status: 0,
            result: { webApiServerCredential: { accessToken: 'coral-token-xyz', expiresIn: 7200 } },
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const harness = createTestHarness({ fetchImpl: mockFetch });
    tempDirsToClean.push(harness.dataDir);

    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    const startedState = await harness.invoke(IPC_CHANNELS.START_OAUTH_WINDOW);
    expect(startedState.auth.status).toBe('signing_in');
    expect(harness.oauthWindows).toHaveLength(1);

    const oauthWin = harness.oauthWindows[0]!;
    expect(oauthWin.options.webPreferences).toEqual({
      partition: 'persist:nintendo-auth',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    });
    const authorizeUrl = new URL(oauthWin.loadedUrls[0]!);
    expect(authorizeUrl.origin + authorizeUrl.pathname).toBe('https://accounts.nintendo.com/connect/1.0.0/authorize');
    expect(authorizeUrl.searchParams.get('client_id')).toBe('71b963c1b7b6d119');
    expect(authorizeUrl.searchParams.get('redirect_uri')).toBe('npf71b963c1b7b6d119://auth');
    expect(authorizeUrl.searchParams.get('response_type')).toBe('session_token_code');
    expect(authorizeUrl.searchParams.get('session_token_code_challenge_method')).toBe('S256');
    const stateParam = authorizeUrl.searchParams.get('state')!;
    const challengeParam = authorizeUrl.searchParams.get('session_token_code_challenge')!;
    expect(stateParam.length).toBeGreaterThan(10);

    const redirectOutcome = oauthWin.emitRedirect(
      `npf71b963c1b7b6d119://auth#session_token_code=code-redirect-123&state=${encodeURIComponent(stateParam)}`,
    );
    expect(redirectOutcome.prevented).toBe(true);
    expect(oauthWin.closed).toBe(true);

    await vi.waitFor(() => {
      expect(runtime!.getState().auth.status).toBe('authenticated');
    });

    const authedState = runtime!.getState();
    expect(authedState.auth.activeFProvider).toBe('imink');
    expect(authedState.auth.hasSessionToken).toBe(true);
    expect(authedState.auth.watcherAccount).toEqual({
      country: 'US',
      language: 'en-US',
      displayName: 'WatcherTwo',
    });
    expect(JSON.stringify(authedState)).not.toContain('nintendo-session-token-xyz');
    expect(JSON.stringify(authedState)).not.toContain('coral-token-xyz');
    expect(capturedVerifier).not.toBeNull();
    const recomputedChallenge = crypto.createHash('sha256').update(capturedVerifier!).digest('base64url');
    expect(recomputedChallenge).toBe(challengeParam);

    const vaultFile = fs.readFileSync(path.join(harness.dataDir, 'auth-session.vault'), 'utf8');
    expect(vaultFile).not.toContain('nintendo-session-token-xyz');
    expect(vaultFile).not.toContain('coral-token-xyz');

    const restartedRuntime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });
    expect(restartedRuntime!.getState().auth.status).toBe('authenticated');
    expect(restartedRuntime!.getState().auth.watcherAccount?.displayName).toBe('WatcherTwo');
  });

  it('intercepts npf redirect on will-navigate, rejects mismatched PKCE state, and resets when OAuth window closes early', async () => {
    const mockFetch = createNintendoMockFetch({ sessionToken: 'sess-nav', country: 'JP', language: 'ja-JP' });

    const harness = createTestHarness({ fetchImpl: mockFetch });
    tempDirsToClean.push(harness.dataDir);

    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    // 1. User closes OAuth window manually before signing in
    await harness.invoke(IPC_CHANNELS.START_OAUTH_WINDOW);
    expect(runtime!.getState().auth.status).toBe('signing_in');
    harness.oauthWindows[0]!.emitUserClose();
    expect(runtime!.getState().auth.status).toBe('unauthenticated');

    // 2. Mismatched PKCE state must fail without exchanging tokens
    await harness.invoke(IPC_CHANNELS.START_OAUTH_WINDOW);
    const secondWin = harness.oauthWindows[1]!;
    const navOutcomeBad = secondWin.emitNavigate(
      'npf71b963c1b7b6d119://auth#session_token_code=code-bad&state=wrong-state',
    );
    expect(navOutcomeBad.prevented).toBe(true);
    await vi.waitFor(() => {
      expect(runtime!.getState().auth.errorMessage).toMatch(/state mismatch/i);
    });
    expect(runtime!.getState().auth.status).toBe('unauthenticated');
    expect(mockFetch).not.toHaveBeenCalled();

    // 3. Valid will-navigate completes OAuth flow
    await harness.invoke(IPC_CHANNELS.START_OAUTH_WINDOW);
    const thirdWin = harness.oauthWindows[2]!;
    const validState = new URL(thirdWin.loadedUrls[0]!).searchParams.get('state')!;
    const navOutcomeGood = thirdWin.emitNavigate(
      `npf71b963c1b7b6d119://auth#session_token_code=code-ok&state=${encodeURIComponent(validState)}`,
    );
    expect(navOutcomeGood.prevented).toBe(true);
    expect(thirdWin.closed).toBe(true);
    await vi.waitFor(() => {
      expect(runtime!.getState().auth.status).toBe('authenticated');
    });
  });

  it('supports system-browser PKCE fallback and manual npf redirect URL paste', async () => {
    const mockFetch = createNintendoMockFetch({ sessionToken: 'sess-manual', country: 'GB', language: 'en-GB' });

    const harness = createTestHarness({ fetchImpl: mockFetch });
    tempDirsToClean.push(harness.dataDir);

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    const browserState = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(browserState.auth.pendingSystemBrowserUrl).toBe(true);
    expect(harness.openedExternalUrls).toHaveLength(1);
    const externalUrl = new URL(harness.openedExternalUrls[0]!);
    expect(externalUrl.origin + externalUrl.pathname).toBe('https://accounts.nintendo.com/connect/1.0.0/authorize');
    const expectedState = externalUrl.searchParams.get('state')!;

    const badPaste = await harness.invoke(IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL, 'https://example.com/not-npf');
    expect(badPaste.auth.status).toBe('unauthenticated');
    expect(badPaste.auth.errorMessage).toMatch(/npf71b963c1b7b6d119:\/\/auth/i);
    expect(badPaste.auth.pendingSystemBrowserUrl).toBe(true);

    const goodPaste = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      `npf71b963c1b7b6d119://auth#session_token_code=manual-code-456&state=${encodeURIComponent(expectedState)}`,
    );
    expect(goodPaste.auth.status).toBe('authenticated');
    expect(goodPaste.auth.pendingSystemBrowserUrl).toBe(false);
    expect(goodPaste.auth.watcherAccount?.country).toBe('GB');
  });

  it('falls back from imink to nxapi-znca-api on outage, and honors persisted custom self-hosted f URL override', async () => {
    const calledUrls: string[] = [];
    let customMode = false;

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);
      if (url.endsWith('/api/session_token')) {
        return new Response(JSON.stringify({ session_token: 'sess-fp' }), { status: 200 });
      }
      if (url.endsWith('/api/token')) {
        return new Response(JSON.stringify({ id_token: 'id-fp', access_token: 'acc-fp' }), { status: 200 });
      }
      if (url.endsWith('/users/me')) {
        return new Response(JSON.stringify({ country: 'CA', birthday: '1997-07-07', language: 'en-CA' }), {
          status: 200,
        });
      }
      if (url === 'https://api.imink.app/config') {
        return new Response(JSON.stringify({ nso_version: '2.10.1' }), { status: 200 });
      }
      if (url === 'https://api.imink.app/f') {
        return new Response(JSON.stringify({ error: 'service unavailable' }), { status: 503 });
      }
      if (url === 'https://nxapi-znca-api.fancy.org.uk/api/znca/f') {
        expect(init?.body).toBe(JSON.stringify({ token: 'id-fp', hash_method: 1 }));
        return new Response(JSON.stringify({ f: 'f-fallback', timestamp: 1700000004000, request_id: 'req-fb' }), {
          status: 200,
        });
      }
      if (url === 'https://znca.local.test/api/znca/f') {
        expect(customMode).toBe(true);
        expect(init?.body).toBe(JSON.stringify({ token: 'id-fp', hash_method: 1 }));
        return new Response(JSON.stringify({ f: 'f-custom', timestamp: 1700000005000, request_id: 'req-cust' }), {
          status: 200,
        });
      }
      if (url.endsWith('/v3/Account/Login')) {
        return new Response(
          JSON.stringify({ status: 0, result: { webApiServerCredential: { accessToken: 'coral-fp' } } }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createTestHarness({ fetchImpl: mockFetch });
    tempDirsToClean.push(harness.dataDir);

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    // 1. Default imink fails -> fallback to nxapi-znca-api
    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const st1 = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    const fallbackAuth = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      `npf71b963c1b7b6d119://auth#session_token_code=code-fb&state=${encodeURIComponent(st1)}`,
    );
    expect(fallbackAuth.auth.status).toBe('authenticated');
    expect(fallbackAuth.auth.activeFProvider).toBe('nxapi-znca-api');

    // 2. Reject invalid custom URL
    const invalidCustom = await harness.invoke(IPC_CHANNELS.SET_F_PROVIDER_URL, 'ftp://invalid.local/f');
    expect(invalidCustom.fProviderCustomUrl).toBeNull();
    expect(invalidCustom.auth.errorMessage).toMatch(/https:\/\/ or http:\/\//i);

    // 3. Configure custom self-hosted URL and verify persistence across restart + exclusive routing
    const updatedCustom = await harness.invoke(
      IPC_CHANNELS.SET_F_PROVIDER_URL,
      'https://znca.local.test/api/znca/f',
    );
    expect(updatedCustom.fProviderCustomUrl).toBe('https://znca.local.test/api/znca/f');

    calledUrls.length = 0;
    customMode = true;
    const restarted = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });
    expect(restarted!.getState().fProviderCustomUrl).toBe('https://znca.local.test/api/znca/f');

    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const st2 = new URL(harness.openedExternalUrls.at(-1)!).searchParams.get('state')!;
    const customAuth = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      `npf71b963c1b7b6d119://auth#session_token_code=code-cust&state=${encodeURIComponent(st2)}`,
    );
    expect(customAuth.auth.status).toBe('authenticated');
    expect(customAuth.auth.activeFProvider).toBe('custom');
    expect(calledUrls).toContain('https://znca.local.test/api/znca/f');
    expect(calledUrls).not.toContain('https://api.imink.app/f');
    expect(calledUrls).not.toContain('https://api.imink.app/config');
    expect(calledUrls).not.toContain('https://nxapi-znca-api.fancy.org.uk/api/znca/f');
  });

  it('preserves session_token on transient f-provider outages and invalidates Auth Session on invalid_grant', async () => {
    let fOutage = true;
    let rejectWithInvalidGrant = false;

    const mockFetch = createNintendoMockFetch({
      sessionToken: 'preserved-session-token',
      onTokenRequest: () =>
        rejectWithInvalidGrant
          ? new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
          : null,
      onFRequest: () =>
        fOutage
          ? new Response(JSON.stringify({ error: 'upstream outage' }), { status: 503 })
          : null,
    });

    const harness = createTestHarness({ fetchImpl: mockFetch, discordConnected: true });
    tempDirsToClean.push(harness.dataDir);
    const vaultPath = path.join(harness.dataDir, 'auth-session.vault');

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    // 1. Complete OAuth during transient f-provider outage -> session_token must be preserved
    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const stateParam = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    const outageState = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      `npf71b963c1b7b6d119://auth#session_token_code=code-outage&state=${encodeURIComponent(stateParam)}`,
    );
    expect(outageState.auth.status).toBe('transient_error');
    expect(outageState.auth.hasSessionToken).toBe(true);
    expect(outageState.auth.errorMessage).toMatch(/session_token is preserved/i);
    expect(fs.existsSync(vaultPath)).toBe(true);

    // 2. Provider recovers -> retry uses preserved session_token without re-running browser OAuth
    fOutage = false;
    const recoveredState = await harness.invoke(IPC_CHANNELS.RETRY_AUTH_SESSION);
    expect(recoveredState.auth.status).toBe('authenticated');
    expect(recoveredState.auth.hasSessionToken).toBe(true);
    expect(harness.getClearActivityCount()).toBe(0);

    // 3. Genuine Nintendo invalid_grant invalidates Auth Session & clears Discord if connected
    rejectWithInvalidGrant = true;
    const invalidatedState = await harness.invoke(IPC_CHANNELS.RETRY_AUTH_SESSION);
    expect(invalidatedState.auth.status).toBe('reauth_required');
    expect(invalidatedState.auth.reauthPrompt).toBe('Re-authenticate Watcher Account');
    expect(invalidatedState.auth.hasSessionToken).toBe(false);
    expect(fs.existsSync(vaultPath)).toBe(false);
    expect(harness.getClearActivityCount()).toBe(1);
  });

  it('signs out cleanly: clears Discord activity when connected, deletes vault, and clears OAuth partition', async () => {
    const mockFetch = createNintendoMockFetch({ sessionToken: 'sess-signout' });

    const harness = createTestHarness({ fetchImpl: mockFetch, discordConnected: true });
    tempDirsToClean.push(harness.dataDir);
    const vaultPath = path.join(harness.dataDir, 'auth-session.vault');

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
      initialPresence: {
        mode: 'live',
        targetName: 'Main Switch',
        platform: 'Switch 2',
        gameName: 'Mario Kart World',
      },
    });

    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const st = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    const authed = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      `npf71b963c1b7b6d119://auth#session_token_code=code-so&state=${encodeURIComponent(st)}`,
    );
    expect(authed.auth.status).toBe('authenticated');
    expect(fs.existsSync(vaultPath)).toBe(true);

    const signedOut = await harness.invoke(IPC_CHANNELS.SIGN_OUT);
    expect(signedOut.auth.status).toBe('unauthenticated');
    expect(signedOut.auth.hasSessionToken).toBe(false);
    expect(signedOut.auth.watcherAccount).toBeNull();
    expect(signedOut.preview.mode).toBe('idle');
    expect(signedOut.preview.outgoingDiscordPayload).toBeNull();
    expect(harness.getClearActivityCount()).toBe(1);
    expect(fs.existsSync(vaultPath)).toBe(false);
    expect(harness.clearedPartitions).toEqual(['persist:nintendo-auth']);

    // Verify restart stays unauthenticated
    const restarted = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });
    expect(restarted!.getState().auth.status).toBe('unauthenticated');

    // Verify Sign Out when Discord is disconnected still clears vault & partition without calling clearActivity
    harness.setDiscordConnected(false);
    await harness.invoke(IPC_CHANNELS.SIGN_OUT);
    expect(harness.getClearActivityCount()).toBe(1);
    expect(harness.clearedPartitions).toEqual(['persist:nintendo-auth', 'persist:nintendo-auth']);
  });
});
