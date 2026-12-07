import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRuntime } from '../../src/main/appRuntime';
import { TokenVault } from '../../src/main/tokenVault';
import { IPC_CHANNELS } from '../../src/shared/ipc';
import type { AppPlatform } from '../../src/shared/types';
import {
  acceptZncaOnboarding,
  createRuntimeTestHarness,
  encodeCoralTestBinary,
  handleZncaV4TestRequest,
} from './helpers/runtimeHarness';

const tempDirsToClean: string[] = [];

function makeRedirectUrl(code: string, state: string, scheme = 'npf71b963c1b7b6d119'): string {
  return `${scheme}://auth#session_token_code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;
}

function createNintendoMockFetch(options: {
  sessionToken?: string;
  country?: string;
  language?: string;
  onTokenRequest?: () => Response | null;
  onFRequest?: (url: string, init?: RequestInit) => Response | null;
  onFriendsRequest?: () => Response | null;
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
          id: '0011223344556677',
          country: options.country ?? 'US',
          birthday: '2000-01-01',
          language: options.language ?? 'en-US',
        }),
        { status: 200 },
      );
    }
    if (url.endsWith('/f')) {
      const override = options.onFRequest?.(url, init);
      if (override) return override;
    }
    const zncaRes = handleZncaV4TestRequest(url, init);
    if (zncaRes) return zncaRes;
    if (url.endsWith('/v4/Account/Login') || url.endsWith('/v4/Account/GetToken')) {
      return encodeCoralTestBinary({
        status: 0,
        result: { webApiServerCredential: { accessToken: 'coral-default' } },
      });
    }
    if (url.endsWith('/v4/Friend/List')) {
      const override = options.onFriendsRequest?.();
      if (override) return override;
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
    const harness = createRuntimeTestHarness({ encryptionAvailable: false });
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

    const afterAttempt = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(afterAttempt.auth.status).toBe('vault_unavailable');
    expect(afterAttempt.auth.pendingSystemBrowserUrl).toBe(false);
    expect(harness.openedExternalUrls).toHaveLength(0);

    const afterManualAttempt = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('blocked', 'blocked'),
    );
    expect(afterManualAttempt.auth.status).toBe('vault_unavailable');
    expect(fs.existsSync(path.join(harness.dataDir, 'auth-session.vault'))).toBe(false);
  });

  it.each<[AppPlatform, string, RegExp | null]>([
    ['win32', 'Windows credential encryption', /keychain/i],
    ['darwin', 'macOS Keychain encryption', /windows/i],
    ['linux', 'OS credential encryption', /windows|keychain/i],
  ])(
    'reports OS-accurate encryption unavailable errors on %s for runtime state and TokenVault.save without plaintext fallback',
    async (platform, expectedPhrase, forbiddenPattern) => {
      const harness = createRuntimeTestHarness({ platform, encryptionAvailable: false });
      tempDirsToClean.push(harness.dataDir);

      const runtime = await createAppRuntime(harness.host, {
        preloadPath: '/app/preload.cjs',
        vaultDir: harness.dataDir,
        fetch: harness.fetchImpl,
        discordTransport: harness.discordTransport,
      });

      const initialState = runtime!.getState();
      expect(initialState.auth.status).toBe('vault_unavailable');
      expect(initialState.auth.errorMessage).toContain(expectedPhrase);
      expect(initialState.auth.errorMessage).toMatch(/refusing plaintext/i);
      if (forbiddenPattern) {
        expect(initialState.auth.errorMessage).not.toMatch(forbiddenPattern);
      }

      const afterAttempt = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
      expect(afterAttempt.auth.status).toBe('vault_unavailable');
      expect(afterAttempt.auth.errorMessage).toContain(expectedPhrase);
      expect(harness.openedExternalUrls).toHaveLength(0);

      const vault = new TokenVault(harness.dataDir, harness.host.safeStorage, platform);
      await expect(
        vault.save({
          sessionToken: 'never-store-plaintext',
          coralAccessToken: null,
          coralTokenExpiresAtMs: null,
          activeFProvider: null,
          watcherAccount: null,
        }),
      ).rejects.toThrow(expectedPhrase);
      if (forbiddenPattern) {
        await expect(
          vault.save({
            sessionToken: 'never-store-plaintext',
            coralAccessToken: null,
            coralTokenExpiresAtMs: null,
            activeFProvider: null,
            watcherAccount: null,
          }),
        ).rejects.not.toThrow(forbiddenPattern);
      }
      expect(fs.existsSync(path.join(harness.dataDir, 'auth-session.vault'))).toBe(false);
    },
  );

  it('restores an encrypted Auth Session and transparently re-encrypts on safeStorage key rotation', async () => {
    const harness = createRuntimeTestHarness({
      shouldReEncrypt: true,
      now: () => 1_700_000_000_000,
    });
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
    const harness = createRuntimeTestHarness({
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

  it('surfaces OS-accurate Windows credential decryption error copy on win32 decryption failure', async () => {
    const harness = createRuntimeTestHarness({
      platform: 'win32',
      decryptError: new Error('DPAPI CryptUnprotectData failed'),
    });
    tempDirsToClean.push(harness.dataDir);
    fs.writeFileSync(path.join(harness.dataDir, 'auth-session.vault'), Buffer.from('corrupt-dpapi-blob'));

    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    const state = runtime!.getState();
    expect(state.auth.status).toBe('reauth_required');
    expect(state.auth.reauthPrompt).toBe('Re-authenticate Watcher Account');
    expect(state.auth.errorMessage).toMatch(/Windows credential decryption failed/i);
    expect(state.auth.errorMessage).not.toMatch(/keychain/i);
  });

  it('completes primary System Browser OAuth PKCE flow, nxapi-znca-api Coral v4 Login, and vault restart', async () => {
    let capturedVerifier: string | null = null;

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body = typeof init?.body === 'string' ? init.body : null;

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
          JSON.stringify({
            id: '0123456789abcdef',
            country: 'US',
            birthday: '1999-05-15',
            language: 'en-US',
            nickname: 'WatcherTwo',
          }),
          { status: 200 },
        );
      }
      if (url === 'https://nxapi-znca-api.fancy.org.uk/api/znca/f') {
        expect(body).not.toContain('nintendo-session-token-xyz');
        expect(body).not.toContain('na-access-token');
        expect(JSON.parse(body!)).toEqual({
          hash_method: '1',
          token: 'short-lived-id-jwt',
          na_id: '0123456789abcdef',
          encrypt_token_request: {
            url: 'https://api-lp1.znc.srv.nintendo.net/v4/Account/Login',
            parameter: {
              naIdToken: 'short-lived-id-jwt',
              language: 'en-US',
              timestamp: 0,
              requestId: '',
              f: '',
            },
          },
        });
        expect(headers['user-agent']).toMatch(/^nxrpc\//);
        expect(headers['x-znca-client-version']).toBe('d8fAZDPzwimzQ7c6');
        expect(headers['x-znca-version']).toBe('3.6.0');
      }
      const zncaRes = handleZncaV4TestRequest(url, init);
      if (zncaRes) return zncaRes;
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v4/Account/Login') {
        expect(headers['x-productversion']).toBe('3.6.0');
        expect(headers['user-agent']).toContain('com.nintendo.znca/3.6.0');
        expect(headers['content-type']).toBe('application/octet-stream');
        return encodeCoralTestBinary({
          status: 0,
          result: { webApiServerCredential: { accessToken: 'coral-token-xyz', expiresIn: 7200 } },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const harness = createRuntimeTestHarness({ fetchImpl: mockFetch });
    tempDirsToClean.push(harness.dataDir);

    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    await acceptZncaOnboarding(harness);
    const startedState = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(startedState.auth.status).toBe('unauthenticated');
    expect(startedState.auth.pendingSystemBrowserUrl).toBe(true);
    expect(startedState.auth.errorMessage).toBeNull();
    expect(harness.openedExternalUrls).toHaveLength(1);

    const authorizeUrl = new URL(harness.openedExternalUrls[0]!);
    expect(authorizeUrl.origin + authorizeUrl.pathname).toBe('https://accounts.nintendo.com/connect/1.0.0/authorize');
    expect(authorizeUrl.searchParams.get('client_id')).toBe('71b963c1b7b6d119');
    expect(authorizeUrl.searchParams.get('redirect_uri')).toBe('npf71b963c1b7b6d119://auth');
    expect(authorizeUrl.searchParams.get('response_type')).toBe('session_token_code');
    expect(authorizeUrl.searchParams.get('scope')).toBe('openid user user.birthday user.screenName');
    expect(authorizeUrl.searchParams.get('session_token_code_challenge_method')).toBe('S256');
    const stateParam = authorizeUrl.searchParams.get('state')!;
    const challengeParam = authorizeUrl.searchParams.get('session_token_code_challenge')!;
    expect(stateParam.length).toBeGreaterThan(10);
    expect(challengeParam.length).toBeGreaterThan(20);

    harness.triggerOpenUrl(makeRedirectUrl('code-redirect-123', stateParam));

    await vi.waitFor(() => {
      expect(runtime!.getState().auth.status).toBe('authenticated');
    });

    const authedState = runtime!.getState();
    expect(authedState.auth.pendingSystemBrowserUrl).toBe(false);
    expect(authedState.auth.activeFProvider).toBe('nxapi-znca-api');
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

  it('generates a fresh PKCE state when reopening System Browser OAuth while waiting and rejects callbacks carrying the superseded state', async () => {
    const mockFetch = createNintendoMockFetch({ sessionToken: 'sess-reopen', country: 'JP', language: 'ja-JP' });

    const harness = createRuntimeTestHarness({ fetchImpl: mockFetch });
    tempDirsToClean.push(harness.dataDir);

    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    await acceptZncaOnboarding(harness);

    const firstLaunch = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(firstLaunch.auth.pendingSystemBrowserUrl).toBe(true);
    expect(harness.openedExternalUrls).toHaveLength(1);
    const firstUrl = new URL(harness.openedExternalUrls[0]!);
    const firstState = firstUrl.searchParams.get('state')!;
    const firstChallenge = firstUrl.searchParams.get('session_token_code_challenge')!;

    // Reopen System Browser while still waiting -> rotates PKCE state and challenge
    const secondLaunch = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(secondLaunch.auth.pendingSystemBrowserUrl).toBe(true);
    expect(secondLaunch.auth.errorMessage).toBeNull();
    expect(harness.openedExternalUrls).toHaveLength(2);
    const secondUrl = new URL(harness.openedExternalUrls[1]!);
    const secondState = secondUrl.searchParams.get('state')!;
    const secondChallenge = secondUrl.searchParams.get('session_token_code_challenge')!;
    expect(secondState).not.toBe(firstState);
    expect(secondChallenge).not.toBe(firstChallenge);

    // Callback from the abandoned tab carrying superseded state must be rejected without exchanging tokens
    harness.triggerOpenUrl(makeRedirectUrl('code-stale', firstState));
    await vi.waitFor(() => {
      expect(runtime!.getState().auth.errorMessage).toMatch(/state mismatch/i);
    });
    expect(runtime!.getState().auth.status).toBe('unauthenticated');
    expect(runtime!.getState().auth.pendingSystemBrowserUrl).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();

    // Manual paste carrying superseded state is also rejected while keeping the latest waiting flow active
    const stalePaste = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('code-stale-paste', firstState),
    );
    expect(stalePaste.auth.status).toBe('unauthenticated');
    expect(stalePaste.auth.pendingSystemBrowserUrl).toBe(true);
    expect(stalePaste.auth.errorMessage).toMatch(/state mismatch/i);
    expect(mockFetch).not.toHaveBeenCalled();

    // Callback from the active browser tab carrying the latest state completes authentication cleanly
    harness.triggerOpenUrl(makeRedirectUrl('code-fresh', secondState));
    await vi.waitFor(() => {
      expect(runtime!.getState().auth.status).toBe('authenticated');
    });
    expect(runtime!.getState().auth.pendingSystemBrowserUrl).toBe(false);
    expect(runtime!.getState().auth.errorMessage).toBeNull();
  });

  it('clears waiting state, discards pending PKCE state, and surfaces an error when System Browser launch fails', async () => {
    const mockFetch = createNintendoMockFetch({ sessionToken: 'sess-after-retry' });

    const harness = createRuntimeTestHarness({
      fetchImpl: mockFetch,
      openExternalError: new Error('Unable to launch system browser'),
    });
    tempDirsToClean.push(harness.dataDir);

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    await acceptZncaOnboarding(harness);

    // 1. Initial browser launch failure resets waiting state and surfaces error
    const failedLaunch = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(failedLaunch.auth.status).toBe('unauthenticated');
    expect(failedLaunch.auth.pendingSystemBrowserUrl).toBe(false);
    expect(failedLaunch.auth.errorMessage).toBe('Unable to launch system browser');
    expect(harness.openedExternalUrls).toHaveLength(0);

    // Pending PKCE state was discarded, so submitting a redirect URL reports no active sign-in flow
    const pasteAfterFailure = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('orphan', 'orphan'),
    );
    expect(pasteAfterFailure.auth.status).toBe('unauthenticated');
    expect(pasteAfterFailure.auth.pendingSystemBrowserUrl).toBe(false);
    expect(pasteAfterFailure.auth.errorMessage).toMatch(/no active watcher account sign-in flow/i);
    expect(mockFetch).not.toHaveBeenCalled();

    // 2. Successful launch followed by a failing reopen also clears waiting state and discards prior PKCE state
    harness.setOpenExternalError(null);
    const opened = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(opened.auth.pendingSystemBrowserUrl).toBe(true);
    const priorState = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;

    harness.setOpenExternalError(new Error('OS URL handler unavailable'));
    const failedReopen = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(failedReopen.auth.status).toBe('unauthenticated');
    expect(failedReopen.auth.pendingSystemBrowserUrl).toBe(false);
    expect(failedReopen.auth.errorMessage).toBe('OS URL handler unavailable');

    const staleAfterFailedReopen = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('code-old', priorState),
    );
    expect(staleAfterFailedReopen.auth.status).toBe('unauthenticated');
    expect(staleAfterFailedReopen.auth.errorMessage).toMatch(/no active watcher account sign-in flow/i);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('supports system-browser PKCE fallback and manual npf redirect URL paste', async () => {
    const mockFetch = createNintendoMockFetch({ sessionToken: 'sess-manual', country: 'GB', language: 'en-GB' });

    const harness = createRuntimeTestHarness({ fetchImpl: mockFetch });
    tempDirsToClean.push(harness.dataDir);

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    await acceptZncaOnboarding(harness);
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
    expect(mockFetch).not.toHaveBeenCalled();

    const mismatchedStatePaste = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('manual-code-456', 'wrong-state'),
    );
    expect(mismatchedStatePaste.auth.status).toBe('unauthenticated');
    expect(mismatchedStatePaste.auth.errorMessage).toMatch(/state mismatch/i);
    expect(mismatchedStatePaste.auth.pendingSystemBrowserUrl).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();

    const goodPaste = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('manual-code-456', expectedState),
    );
    expect(goodPaste.auth.status).toBe('authenticated');
    expect(goodPaste.auth.pendingSystemBrowserUrl).toBe(false);
    expect(goodPaste.auth.watcherAccount?.country).toBe('GB');
    expect(fs.existsSync(path.join(harness.dataDir, 'auth-session.vault'))).toBe(true);
  });

  it('registers npf71b963c1b7b6d119 protocol and automatically completes system-browser sign-in on OS open-url callback', async () => {
    const mockFetch = createNintendoMockFetch({
      sessionToken: 'sess-open-url',
      country: 'US',
      language: 'en-US',
    });

    const harness = createRuntimeTestHarness({ fetchImpl: mockFetch });
    tempDirsToClean.push(harness.dataDir);

    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    expect(harness.registeredProtocols).toContain('npf71b963c1b7b6d119');

    await acceptZncaOnboarding(harness);
    const browserState = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(browserState.auth.pendingSystemBrowserUrl).toBe(true);
    const expectedState = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;

    // Stray/unrelated protocol callbacks should be ignored
    harness.triggerOpenUrl('https://example.com/ignored');
    expect(runtime!.getState().auth.status).toBe('unauthenticated');

    // macOS delivers the Nintendo OAuth callback URL back to nxrpc via open-url
    harness.triggerOpenUrl(makeRedirectUrl('open-url-code-789', expectedState));

    await vi.waitFor(() => {
      expect(runtime!.getState().auth.status).toBe('authenticated');
    });
    expect(runtime!.getState().auth.pendingSystemBrowserUrl).toBe(false);
    expect(runtime!.getState().fullWindowVisible).toBe(true);

    // Duplicate/stale open-url after sign-in completes must not clobber authenticated state
    harness.triggerOpenUrl(makeRedirectUrl('stale-code', expectedState));
    expect(runtime!.getState().auth.status).toBe('authenticated');
    expect(runtime!.getState().auth.errorMessage).toBeNull();
  });

  it('completes Windows Watcher Account PKCE flow on second-instance protocol argv and focuses Full Window', async () => {
    const mockFetch = createNintendoMockFetch({
      sessionToken: 'sess-win-second-instance',
      country: 'US',
      language: 'en-US',
    });

    const harness = createRuntimeTestHarness({
      platform: 'win32',
      startupArgs: ['C:\\Users\\player\\AppData\\Local\\Programs\\nxrpc\\nxrpc.exe'],
      fetchImpl: mockFetch,
    });
    tempDirsToClean.push(harness.dataDir);

    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    expect(harness.registeredProtocols).toContain('npf71b963c1b7b6d119');
    const fullEntry = harness.createdWindows.find((w) => w.options.kind === 'full')!;
    expect(fullEntry.win.isVisible()).toBe(true);

    await acceptZncaOnboarding(harness);
    const browserState = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(browserState.auth.pendingSystemBrowserUrl).toBe(true);
    const expectedState = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;

    // User closes Full Window to tray while completing sign-in in Edge/Chrome
    fullEntry.win.close();
    expect(fullEntry.win.isVisible()).toBe(false);
    const focusBeforeCallback = fullEntry.win.focusedCount;

    // Windows launches second instance with executable path, flags, and protocol URL
    harness.triggerSecondInstance([
      'C:\\Users\\player\\AppData\\Local\\Programs\\nxrpc\\nxrpc.exe',
      '--allow-file-access-from-files',
      makeRedirectUrl('win-code-123', expectedState, 'NPF71B963C1B7B6D119'),
    ]);

    await vi.waitFor(() => {
      expect(runtime!.getState().auth.status).toBe('authenticated');
    });
    expect(runtime!.getState().auth.pendingSystemBrowserUrl).toBe(false);
    expect(fullEntry.win.isVisible()).toBe(true);
    expect(fullEntry.win.focusedCount).toBe(focusBeforeCallback + 1);
  });

  it('handles Windows cold-start npf protocol URLs gracefully by opening Full Window without crashing or clobbering auth state', async () => {
    const harness = createRuntimeTestHarness({
      platform: 'win32',
      startupArgs: [
        'C:\\Users\\player\\AppData\\Local\\Programs\\nxrpc\\nxrpc.exe',
        '--hidden',
        makeRedirectUrl('cold-start-code', 'stale-state'),
      ],
    });
    tempDirsToClean.push(harness.dataDir);

    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    const fullEntry = harness.createdWindows.find((w) => w.options.kind === 'full')!;
    expect(fullEntry.win.isVisible()).toBe(true);
    expect(fullEntry.win.focusedCount).toBe(1);
    expect(runtime!.getState().fullWindowVisible).toBe(true);
    expect(runtime!.getState().auth.status).toBe('unauthenticated');
    expect(runtime!.getState().auth.errorMessage).toBeNull();

    // Also verify cold-start with non-auth/malformed npf protocol URL on Windows
    const malformedHarness = createRuntimeTestHarness({
      platform: 'win32',
      startupArgs: [
        'C:\\Users\\player\\AppData\\Local\\Programs\\nxrpc\\nxrpc.exe',
        '--hidden',
        'npf71b963c1b7b6d119://not-a-valid-callback',
      ],
    });
    tempDirsToClean.push(malformedHarness.dataDir);

    const malformedRuntime = await createAppRuntime(malformedHarness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: malformedHarness.dataDir,
      fetch: malformedHarness.fetchImpl,
      discordTransport: malformedHarness.discordTransport,
    });

    const malformedFull = malformedHarness.createdWindows.find((w) => w.options.kind === 'full')!;
    expect(malformedFull.win.isVisible()).toBe(true);
    expect(malformedFull.win.focusedCount).toBe(1);
    expect(malformedRuntime!.getState().auth.status).toBe('unauthenticated');
    expect(malformedRuntime!.getState().auth.errorMessage).toBeNull();
  });

  it('refreshes nxapi-auth tokens (refresh_token + 401 invalid_token retry) and honors persisted custom self-hosted URL override', async () => {
    const calledUrls: string[] = [];
    const oauthTokenGrants: string[] = [];
    let customMode = false;
    let rejectBearerOnce = false;
    let nowMs = 1_700_000_000_000;
    let tokenIssue = 0;

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const bodyText = typeof init?.body === 'string' ? init.body : '';

      if (url.endsWith('/api/session_token')) {
        return new Response(JSON.stringify({ session_token: 'sess-fp' }), { status: 200 });
      }
      if (url.endsWith('/api/token')) {
        return new Response(JSON.stringify({ id_token: 'id-fp', access_token: 'acc-fp' }), { status: 200 });
      }
      if (url.endsWith('/users/me')) {
        return new Response(
          JSON.stringify({
            id: '0123456789abcdef',
            country: 'CA',
            birthday: '1997-07-07',
            language: 'en-CA',
          }),
          { status: 200 },
        );
      }
      if (url === 'https://nxapi-auth.fancy.org.uk/api/oauth/token') {
        const params = new URLSearchParams(bodyText);
        oauthTokenGrants.push(params.get('grant_type') ?? '');
        tokenIssue += 1;
        return new Response(
          JSON.stringify({
            token_type: 'Bearer',
            access_token: `bearer-v${tokenIssue}`,
            refresh_token: `refresh-v${tokenIssue}`,
            expires_in: 120,
          }),
          { status: 200 },
        );
      }
      if (url === 'https://nxapi-znca-api.fancy.org.uk/api/znca/f') {
        if (rejectBearerOnce && headers.authorization === 'Bearer bearer-v1') {
          rejectBearerOnce = false;
          return new Response(JSON.stringify({ error: 'invalid_token' }), {
            status: 401,
            headers: { 'www-authenticate': 'Bearer error="invalid_token"' },
          });
        }
      }
      if (url.startsWith('https://znca.local.test/')) {
        expect(customMode).toBe(true);
        return handleZncaV4TestRequest(url, init, { skipAuth: true })!;
      }
      const zncaRes = handleZncaV4TestRequest(url, init);
      if (zncaRes) return zncaRes;
      if (url.endsWith('/v4/Account/Login') || url.endsWith('/v4/Account/GetToken')) {
        return encodeCoralTestBinary({
          status: 0,
          result: { webApiServerCredential: { accessToken: 'coral-fp', expiresIn: 7200 } },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createRuntimeTestHarness({ fetchImpl: mockFetch, now: () => nowMs });
    tempDirsToClean.push(harness.dataDir);

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    // 1. Default nxapi-znca-api acquires client_credentials token, handles 401 invalid_token via refresh_token, then refreshes on expiry
    await acceptZncaOnboarding(harness);
    rejectBearerOnce = true;
    await acceptZncaOnboarding(harness);
    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const st1 = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    const authRes = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('code-fb', st1),
    );
    expect(authRes.auth.status).toBe('authenticated');
    expect(authRes.auth.activeFProvider).toBe('nxapi-znca-api');
    expect(oauthTokenGrants).toEqual(['client_credentials', 'refresh_token']);

    // Advance past bearer-v2 expiry (120s) and trigger retry -> refreshes via refresh_token cleanly
    nowMs += 130_000;
    await harness.invoke(IPC_CHANNELS.RETRY_AUTH_SESSION);
    expect(oauthTokenGrants).toEqual(['client_credentials', 'refresh_token', 'refresh_token']);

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

    await acceptZncaOnboarding(harness);
    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const st2 = new URL(harness.openedExternalUrls.at(-1)!).searchParams.get('state')!;
    const customAuth = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('code-cust', st2),
    );
    expect(customAuth.auth.status).toBe('authenticated');
    expect(customAuth.auth.activeFProvider).toBe('custom');
    expect(calledUrls).toContain('https://znca.local.test/api/znca/f');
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

    const harness = createRuntimeTestHarness({ fetchImpl: mockFetch, discordConnected: true });
    tempDirsToClean.push(harness.dataDir);
    const vaultPath = path.join(harness.dataDir, 'auth-session.vault');

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    // 1. Complete OAuth during transient f-provider outage -> session_token must be preserved
    await acceptZncaOnboarding(harness);
    await acceptZncaOnboarding(harness);
    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const stateParam = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    const outageState = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('code-outage', stateParam),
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
    expect(harness.discordEvents).toHaveLength(0);

    // 3. Genuine Nintendo invalid_grant invalidates Auth Session & clears Discord if connected
    rejectWithInvalidGrant = true;
    const invalidatedState = await harness.invoke(IPC_CHANNELS.RETRY_AUTH_SESSION);
    expect(invalidatedState.auth.status).toBe('reauth_required');
    expect(invalidatedState.auth.reauthPrompt).toBe('Re-authenticate Watcher Account');
    expect(invalidatedState.auth.hasSessionToken).toBe(false);
    expect(fs.existsSync(vaultPath)).toBe(false);
    expect(harness.discordEvents).toEqual([{ type: 'clear' }]);
  });

  it('signs out cleanly: clears Discord activity when connected, deletes vault, and clears pending PKCE state without embedded partition cleanup', async () => {
    const mockFetch = createNintendoMockFetch({
      sessionToken: 'sess-signout',
      onFriendsRequest: () =>
        new Response(
          JSON.stringify({
            status: 0,
            result: {
              friends: [
                {
                  nsaId: 'nsa-target-so',
                  name: 'Alex Switch',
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
        ),
    });

    const harness = createRuntimeTestHarness({ fetchImpl: mockFetch, discordConnected: true });
    tempDirsToClean.push(harness.dataDir);
    const vaultPath = path.join(harness.dataDir, 'auth-session.vault');

    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    await acceptZncaOnboarding(harness);
    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const st = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    const authed = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('code-so', st),
    );
    expect(authed.auth.status).toBe('authenticated');
    expect(fs.existsSync(vaultPath)).toBe(true);

    const selected = await harness.invoke(IPC_CHANNELS.SELECT_TARGET_PROFILE, 'nsa-target-so');
    expect(selected.preview.mode).toBe('live');

    const signedOut = await harness.invoke(IPC_CHANNELS.SIGN_OUT);
    expect(signedOut.auth.status).toBe('unauthenticated');
    expect(signedOut.auth.hasSessionToken).toBe(false);
    expect(signedOut.auth.pendingSystemBrowserUrl).toBe(false);
    expect(signedOut.auth.watcherAccount).toBeNull();
    expect(signedOut.preview.mode).toBe('idle');
    expect(signedOut.preview.outgoingDiscordPayload).toBeNull();
    expect(harness.discordEvents.filter((e) => e.type === 'clear')).toHaveLength(1);
    expect(fs.existsSync(vaultPath)).toBe(false);

    // Verify restart stays unauthenticated
    const restarted = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });
    expect(restarted!.getState().auth.status).toBe('unauthenticated');

    // Verify Sign Out while waiting for browser clears pending PKCE state and does not call clearActivity when Discord is disconnected
    harness.setDiscordConnected(false);
    const waitingState = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(waitingState.auth.pendingSystemBrowserUrl).toBe(true);
    const abandonedState = new URL(harness.openedExternalUrls.at(-1)!).searchParams.get('state')!;

    const signedOutWhileWaiting = await harness.invoke(IPC_CHANNELS.SIGN_OUT);
    expect(signedOutWhileWaiting.auth.status).toBe('unauthenticated');
    expect(signedOutWhileWaiting.auth.pendingSystemBrowserUrl).toBe(false);
    expect(harness.discordEvents.filter((e) => e.type === 'clear')).toHaveLength(1);

    const latePaste = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('late', abandonedState),
    );
    expect(latePaste.auth.status).toBe('unauthenticated');
    expect(latePaste.auth.errorMessage).toMatch(/no active watcher account sign-in flow/i);
  });
});

describe('Coral v4, nxapi-auth, and pre-sign-in consent regressions', () => {
  it('enforces hosted nxapi-znca-api consent gate, preserves session_token when nxapi-auth client_id is missing, and completes Coral v4 Login + nxapi-auth discovery without disk token leakage', async () => {
    const calledUrls: string[] = [];
    let authTokenIssuance = 0;

    const loginEncryptedReq = Buffer.from('coral-login-enc-req-bytes');
    const loginEncryptedRes = Buffer.from('coral-login-enc-res-bytes');
    const loginDecryptedJson = JSON.stringify({
      status: 0,
      result: { webApiServerCredential: { accessToken: 'coral-v4-access', expiresIn: 7200 } },
    });

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const bodyText = typeof init?.body === 'string' ? init.body : null;

      if (url === 'https://accounts.nintendo.com/connect/1.0.0/api/session_token') {
        return new Response(JSON.stringify({ session_token: 'sess-coral-v4' }), { status: 200 });
      }
      if (url === 'https://accounts.nintendo.com/connect/1.0.0/api/token') {
        return new Response(JSON.stringify({ id_token: 'id-coral-v4', access_token: 'acc-coral-v4' }), {
          status: 200,
        });
      }
      if (url === 'https://api.accounts.nintendo.com/2.0.0/users/me') {
        return new Response(
          JSON.stringify({
            id: '0123456789abcdef',
            country: 'US',
            birthday: '1999-05-15',
            language: 'en-US',
            nickname: 'WatcherV4',
          }),
          { status: 200 },
        );
      }
      if (url === 'https://nxapi-znca-api.fancy.org.uk/.well-known/oauth-protected-resource') {
        return new Response(
          JSON.stringify({
            resource: 'https://nxapi-znca-api.fancy.org.uk',
            authorization_servers: ['https://nxapi-auth.fancy.org.uk'],
          }),
          { status: 200 },
        );
      }
      if (url === 'https://nxapi-znca-api.fancy.org.uk/.well-known/oauth-protected-resource/api/znca') {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (url === 'https://nxapi-auth.fancy.org.uk/.well-known/oauth-authorization-server') {
        return new Response(
          JSON.stringify({
            issuer: 'https://nxapi-auth.fancy.org.uk',
            token_endpoint: 'https://nxapi-auth.fancy.org.uk/api/oauth/token',
          }),
          { status: 200 },
        );
      }
      if (url === 'https://nxapi-auth.fancy.org.uk/api/oauth/token') {
        const params = new URLSearchParams(bodyText ?? '');
        expect(params.get('grant_type')).toBe('client_credentials');
        expect(params.get('client_id')).toBe('user-nxapi-client-id');
        expect(params.get('scope')).toBe('ca:gf ca:er ca:dr');
        authTokenIssuance += 1;
        return new Response(
          JSON.stringify({
            token_type: 'Bearer',
            access_token: `nxapi-bearer-${authTokenIssuance}`,
            refresh_token: `nxapi-refresh-${authTokenIssuance}`,
            expires_in: 3600,
          }),
          { status: 200 },
        );
      }
      if (url === 'https://nxapi-znca-api.fancy.org.uk/api/znca/config') {
        expect(headers['x-znca-client-version']).toBe('d8fAZDPzwimzQ7c6');
        expect(headers['x-znca-platform']).toBe('Android');
        expect(headers['user-agent']).toMatch(/^nxrpc\//);
        return new Response(JSON.stringify({ nso_version: '3.6.0' }), { status: 200 });
      }
      if (url === 'https://nxapi-znca-api.fancy.org.uk/api/znca/f') {
        if (!headers.authorization) {
          return new Response(JSON.stringify({ error: 'unauthorised' }), {
            status: 401,
            headers: {
              'www-authenticate':
                'Bearer error="unauthorised", error_description="Missing request authorisation"',
            },
          });
        }
        expect(headers.authorization).toBe('Bearer nxapi-bearer-1');
        expect(headers['x-znca-client-version']).toBe('d8fAZDPzwimzQ7c6');
        expect(headers['x-znca-platform']).toBe('Android');
        expect(headers['x-znca-version']).toBe('3.6.0');
        const payload = JSON.parse(bodyText!);
        expect(payload).toEqual({
          hash_method: '1',
          token: 'id-coral-v4',
          na_id: '0123456789abcdef',
          encrypt_token_request: {
            url: 'https://api-lp1.znc.srv.nintendo.net/v4/Account/Login',
            parameter: {
              naIdToken: 'id-coral-v4',
              language: 'en-US',
              timestamp: 0,
              requestId: '',
              f: '',
            },
          },
        });
        expect(payload.timestamp).toBeUndefined();
        expect(payload.request_id).toBeUndefined();
        return new Response(
          JSON.stringify({
            f: 'v4-f-hash',
            timestamp: 1700000001,
            request_id: 'req-v4-1',
            encrypted_token_request: loginEncryptedReq.toString('base64'),
          }),
          { status: 200 },
        );
      }
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v4/Account/Login') {
        expect(headers['content-type']).toBe('application/octet-stream');
        expect(headers.accept).toBe('application/octet-stream,application/json');
        expect(headers['x-platform']).toBe('Android');
        expect(headers['x-productversion']).toBe('3.6.0');
        expect(headers['user-agent']).toContain('com.nintendo.znca/3.6.0');
        expect(Buffer.from(init?.body as Uint8Array)).toEqual(loginEncryptedReq);
        return new Response(loginEncryptedRes, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://nxapi-znca-api.fancy.org.uk/api/znca/decrypt-response') {
        expect(headers.authorization).toBe('Bearer nxapi-bearer-1');
        expect(headers.accept).toBe('text/plain');
        const payload = JSON.parse(bodyText!);
        expect(payload.data).toBe(loginEncryptedRes.toString('base64'));
        return new Response(loginDecryptedJson, {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createRuntimeTestHarness({ fetchImpl: mockFetch });
    tempDirsToClean.push(harness.dataDir);
    const runtime = await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    // 1. Pre-sign-in consent gate blocks hosted OAuth until acknowledged
    const blockedStart = await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    expect(blockedStart.auth.pendingSystemBrowserUrl).toBe(false);
    expect(blockedStart.auth.errorMessage).toMatch(/consent|terms|disclosure|nxapi-znca-api/i);
    expect(harness.openedExternalUrls).toHaveLength(0);

    // 2. Accept consent WITHOUT setting nxapiAuthClientId yet -> OAuth saves session_token, surfaces clear Client ID prompt
    const afterConsent = await harness.invoke(IPC_CHANNELS.SET_ZNCA_CONSENT, true);
    expect(afterConsent.zncaConsentAccepted).toBe(true);

    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const authorizeUrl = new URL(harness.openedExternalUrls[0]!);
    expect(authorizeUrl.searchParams.get('scope')).toBe('openid user user.birthday user.screenName');
    const st = authorizeUrl.searchParams.get('state')!;

    const missingClientRes = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('code-v4', st),
    );
    expect(missingClientRes.auth.hasSessionToken).toBe(true);
    expect(missingClientRes.auth.status).toBe('transient_error');
    expect(missingClientRes.auth.errorMessage).toMatch(/client id|nxapi-auth/i);
    expect(missingClientRes.auth.errorMessage).toMatch(/session_token is preserved/i);

    // 3. Configure nxapi-auth Client ID and retry -> completes Coral v4 Login via encrypted binary exchange
    const withClient = await harness.invoke(IPC_CHANNELS.SET_NXAPI_AUTH_CLIENT_ID, 'user-nxapi-client-id');
    expect(withClient.nxapiAuthClientId).toBe('user-nxapi-client-id');

    const recovered = await harness.invoke(IPC_CHANNELS.RETRY_AUTH_SESSION);
    expect(recovered.auth.status).toBe('authenticated');
    expect(recovered.auth.activeFProvider).toBe('nxapi-znca-api');
    expect(recovered.auth.watcherAccount?.displayName).toBe('WatcherV4');
    expect(calledUrls).not.toContain('https://api.imink.app/f');
    expect(calledUrls).not.toContain('https://api-lp1.znc.srv.nintendo.net/v3/Account/Login');

    // Verify nxapi-auth bearer/refresh tokens are NEVER written to settings.json or vault
    const settingsDisk = fs.readFileSync(path.join(harness.dataDir, 'settings.json'), 'utf8');
    const vaultRaw = fs.readFileSync(path.join(harness.dataDir, 'auth-session.vault'), 'utf8');
    const vaultPlain = Buffer.from(vaultRaw.replace(/^enc-v1:/, ''), 'base64').toString('utf8');
    expect(settingsDisk).not.toContain('nxapi-bearer');
    expect(settingsDisk).not.toContain('nxapi-refresh');
    expect(vaultPlain).not.toContain('nxapi-bearer');
    expect(vaultPlain).not.toContain('nxapi-refresh');
    expect(runtime!.getState().auth.status).toBe('authenticated');
  });

  it('explains Coral status 9407 (NSA_NOT_LINKED) as an unlinked Watcher Account with actionable guidance while preserving session_token', async () => {
    const baseFetch = createNintendoMockFetch({ sessionToken: 'sess-unlinked' });
    const mockFetch: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v4/Account/Login') {
        return encodeCoralTestBinary({
          status: 9407,
          errorMessage: 'Nintendo Switch Account is not linked.',
          correlationId: 'corr-9407',
        });
      }
      return baseFetch(input, init);
    });

    const harness = createRuntimeTestHarness({ fetchImpl: mockFetch });
    tempDirsToClean.push(harness.dataDir);
    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    await acceptZncaOnboarding(harness);
    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const st = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    const result = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('code-9407', st),
    );

    expect(result.auth.status).toBe('transient_error');
    expect(result.auth.hasSessionToken).toBe(true);
    expect(result.auth.errorMessage).toMatch(/not linked to a Nintendo Switch/i);
    expect(result.auth.errorMessage).toMatch(/link/i);
    expect(result.auth.errorMessage).toMatch(/9407/);
    expect(result.auth.errorMessage).toMatch(/session_token is preserved/i);
  });

  it('supports custom self-hosted znca URL without nxapi-auth when oauth-protected-resource returns 404 and skips hosted consent gate', async () => {
    const reqBytes = Buffer.from('custom-login-req');
    const resBytes = Buffer.from('custom-login-res');
    const calledUrls: string[] = [];

    const mockFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);
      if (url.endsWith('/api/session_token')) {
        return new Response(JSON.stringify({ session_token: 'sess-custom-v4' }), { status: 200 });
      }
      if (url.endsWith('/api/token')) {
        return new Response(JSON.stringify({ id_token: 'id-custom-v4', access_token: 'acc-custom-v4' }), {
          status: 200,
        });
      }
      if (url.endsWith('/2.0.0/users/me')) {
        return new Response(
          JSON.stringify({ id: 'fedcba9876543210', country: 'JP', language: 'ja-JP', nickname: 'CustomWatcher' }),
          { status: 200 },
        );
      }
      if (url === 'https://selfhosted.local.test/.well-known/oauth-protected-resource/api/znca') {
        return new Response('{}', { status: 404 });
      }
      if (url === 'https://selfhosted.local.test/api/znca/config') {
        return new Response(JSON.stringify({ nso_version: '3.6.0' }), { status: 200 });
      }
      if (url === 'https://selfhosted.local.test/api/znca/f') {
        return new Response(
          JSON.stringify({ f: 'f-custom-v4', timestamp: 1700000001, request_id: 'req-c1' }),
          { status: 200 },
        );
      }
      if (url === 'https://selfhosted.local.test/api/znca/encrypt-request') {
        return new Response(JSON.stringify({ data: reqBytes.toString('base64url') }), { status: 200 });
      }
      if (url === 'https://api-lp1.znc.srv.nintendo.net/v4/Account/Login') {
        return new Response(resBytes, { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === 'https://selfhosted.local.test/api/znca/decrypt-response') {
        return new Response(
          JSON.stringify({
            status: 0,
            result: { webApiServerCredential: { accessToken: 'coral-custom-v4', expiresIn: 7200 } },
          }),
          { status: 200, headers: { 'content-type': 'text/plain' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const harness = createRuntimeTestHarness({ fetchImpl: mockFetch });
    tempDirsToClean.push(harness.dataDir);
    await createAppRuntime(harness.host, {
      preloadPath: '/app/preload.cjs',
      vaultDir: harness.dataDir,
      fetch: harness.fetchImpl,
      discordTransport: harness.discordTransport,
    });

    await harness.invoke(IPC_CHANNELS.SET_F_PROVIDER_URL, 'https://selfhosted.local.test/api/znca');
    await harness.invoke(IPC_CHANNELS.OPEN_OAUTH_SYSTEM_BROWSER);
    const st = new URL(harness.openedExternalUrls[0]!).searchParams.get('state')!;
    const result = await harness.invoke(
      IPC_CHANNELS.SUBMIT_OAUTH_REDIRECT_URL,
      makeRedirectUrl('code-c1', st),
    );

    expect(result.auth.status).toBe('authenticated');
    expect(result.auth.activeFProvider).toBe('custom');
    expect(calledUrls).toContain('https://selfhosted.local.test/api/znca/encrypt-request');
    expect(calledUrls).toContain('https://api-lp1.znc.srv.nintendo.net/v4/Account/Login');
    expect(calledUrls).not.toContain('https://nxapi-znca-api.fancy.org.uk/api/znca/f');
  });

  it('surfaces NXAPI_AUTH_CLIENT_ID env fallback in getState().nxapiAuthClientId without persisting it to settings.json', async () => {
    const previousEnv = process.env.NXAPI_AUTH_CLIENT_ID;
    try {
      process.env.NXAPI_AUTH_CLIENT_ID = '  env-fallback-client-id  ';

      const harness = createRuntimeTestHarness();
      tempDirsToClean.push(harness.dataDir);
      const runtime = await createAppRuntime(harness.host, {
        preloadPath: '/app/preload.cjs',
        vaultDir: harness.dataDir,
        fetch: harness.fetchImpl,
        discordTransport: harness.discordTransport,
      });

      expect(runtime!.getState().nxapiAuthClientId).toBe('env-fallback-client-id');

      // Persisting another setting must NOT write the env fallback into settings.json
      const afterConsent = await harness.invoke(IPC_CHANNELS.SET_ZNCA_CONSENT, true);
      expect(afterConsent.zncaConsentAccepted).toBe(true);
      expect(afterConsent.nxapiAuthClientId).toBe('env-fallback-client-id');

      const settingsPath = path.join(harness.dataDir, 'settings.json');
      const settingsDisk = fs.readFileSync(settingsPath, 'utf8');
      expect(settingsDisk).not.toContain('env-fallback-client-id');
      expect(settingsDisk).not.toContain('nxapiAuthClientId');

      // Explicit user value overrides env var and persists; clearing reverts to env fallback without persisting it
      const overridden = await harness.invoke(
        IPC_CHANNELS.SET_NXAPI_AUTH_CLIENT_ID,
        'explicit-user-client-id',
      );
      expect(overridden.nxapiAuthClientId).toBe('explicit-user-client-id');
      expect(fs.readFileSync(settingsPath, 'utf8')).toContain('explicit-user-client-id');

      const cleared = await harness.invoke(IPC_CHANNELS.SET_NXAPI_AUTH_CLIENT_ID, null);
      expect(cleared.nxapiAuthClientId).toBe('env-fallback-client-id');
      expect(fs.readFileSync(settingsPath, 'utf8')).not.toContain('env-fallback-client-id');
      expect(fs.readFileSync(settingsPath, 'utf8')).not.toContain('nxapiAuthClientId');
    } finally {
      if (previousEnv === undefined) {
        delete process.env.NXAPI_AUTH_CLIENT_ID;
      } else {
        process.env.NXAPI_AUTH_CLIENT_ID = previousEnv;
      }
    }
  });
});
