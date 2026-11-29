import crypto from 'node:crypto';
import type { FProviderKind, WatcherAccountSummary } from '../shared/types';
import type { PersistedAuthSession } from './tokenVault';

export const NINTENDO_CLIENT_ID = '71b963c1b7b6d119';
export const NINTENDO_REDIRECT_URI = 'npf71b963c1b7b6d119://auth';
export const OAUTH_PARTITION = 'persist:nintendo-auth' as const;

const IMINK_F_URL = 'https://api.imink.app/f';
const IMINK_CONFIG_URL = 'https://api.imink.app/config';
const NXAPI_FALLBACK_F_URL = 'https://nxapi-znca-api.fancy.org.uk/api/znca/f';
export const DEFAULT_NSO_VERSION = '2.10.1';
const USER_AGENT_APP = 'nxrpc/0.1.0';

export interface PendingPkceFlow {
  state: string;
  codeVerifier: string;
  authorizeUrl: string;
}

export type AuthFailureKind = 'invalid_grant' | 'transient' | 'invalid_input';

export class NintendoAuthError extends Error {
  readonly kind: AuthFailureKind;

  constructor(kind: AuthFailureKind, message: string) {
    super(message);
    this.name = 'NintendoAuthError';
    this.kind = kind;
  }
}

/** Validates an optional custom f-token provider URL override. */
export function normalizeCustomFProviderUrl(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new NintendoAuthError('invalid_input', 'Custom f-provider URL is not a valid URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new NintendoAuthError('invalid_input', 'Custom f-provider URL must use https:// or http://.');
  }
  return parsed.toString();
}

/** Creates a PKCE verifier, S256 challenge, state nonce, and Nintendo authorize URL. */
export function createPkceFlow(): PendingPkceFlow {
  const state = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

  const url = new URL('https://accounts.nintendo.com/connect/1.0.0/authorize');
  url.searchParams.set('client_id', NINTENDO_CLIENT_ID);
  url.searchParams.set('redirect_uri', NINTENDO_REDIRECT_URI);
  url.searchParams.set('response_type', 'session_token_code');
  url.searchParams.set('scope', 'openid user user.birthday user.mii user.screenName');
  url.searchParams.set('session_token_code_challenge', challenge);
  url.searchParams.set('session_token_code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  url.searchParams.set('theme', 'login_form');

  return { state, codeVerifier, authorizeUrl: url.toString() };
}

export function isOAuthRedirectUrl(url: string): boolean {
  return url.startsWith(NINTENDO_REDIRECT_URI);
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Extracts and validates session_token_code and PKCE state from an npf redirect URL. */
export function parseOAuthRedirectUrl(rawUrl: string, expectedState: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new NintendoAuthError(
      'invalid_input',
      'Invalid redirect URL. Paste the full npf71b963c1b7b6d119://auth#... URL.',
    );
  }

  if (parsed.protocol !== 'npf71b963c1b7b6d119:' || parsed.hostname !== 'auth') {
    throw new NintendoAuthError(
      'invalid_input',
      'Redirect URL must start with npf71b963c1b7b6d119://auth.',
    );
  }

  const fragmentParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const params = fragmentParams.has('session_token_code') || fragmentParams.has('error')
    ? fragmentParams
    : parsed.searchParams;

  const oauthError = params.get('error');
  if (oauthError) {
    throw new NintendoAuthError('invalid_input', `Nintendo OAuth returned error: ${oauthError}`);
  }

  const returnedState = params.get('state');
  const code = params.get('session_token_code');
  if (!returnedState || !constantTimeEquals(returnedState, expectedState)) {
    throw new NintendoAuthError(
      'invalid_input',
      'OAuth state mismatch. Please restart Watcher Account sign-in.',
    );
  }

  if (!code) {
    throw new NintendoAuthError('invalid_input', 'Redirect URL is missing session_token_code.');
  }

  return code;
}

async function fetchJson(
  fetchFn: typeof globalThis.fetch,
  url: string,
  init: RequestInit,
  failureContext: string,
): Promise<{ status: number; ok: boolean; data: Record<string, unknown> }> {
  let response: Response;
  try {
    response = await fetchFn(url, init);
  } catch (error) {
    throw new NintendoAuthError(
      'transient',
      `${failureContext} network request failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
    );
  }

  let data: Record<string, unknown> = {};
  try {
    const parsed = (await response.json()) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = {};
  }

  return { status: response.status, ok: response.ok, data };
}

/** Exchanges an OAuth session_token_code and PKCE verifier for a long-lived session_token. */
export async function exchangeSessionToken(
  fetchFn: typeof globalThis.fetch,
  sessionTokenCode: string,
  codeVerifier: string,
): Promise<string> {
  const res = await fetchJson(
    fetchFn,
    'https://accounts.nintendo.com/connect/1.0.0/api/session_token',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': USER_AGENT_APP,
      },
      body: JSON.stringify({
        client_id: NINTENDO_CLIENT_ID,
        session_token_code: sessionTokenCode,
        session_token_code_verifier: codeVerifier,
      }),
    },
    'Nintendo session_token exchange',
  );

  if (!res.ok || typeof res.data.session_token !== 'string' || res.data.session_token.length === 0) {
    if (res.data.error === 'invalid_grant') {
      throw new NintendoAuthError('invalid_grant', 'Nintendo rejected the OAuth authorization code (invalid_grant).');
    }
    throw new NintendoAuthError(
      'transient',
      `Nintendo session_token exchange failed (HTTP ${res.status}).`,
    );
  }

  return res.data.session_token;
}

async function resolveNsoVersion(
  fetchFn: typeof globalThis.fetch,
  customFProviderUrl: string | null,
): Promise<string> {
  if (customFProviderUrl) {
    return DEFAULT_NSO_VERSION;
  }

  try {
    const res = await fetchJson(
      fetchFn,
      IMINK_CONFIG_URL,
      { method: 'GET', headers: { 'User-Agent': USER_AGENT_APP } },
      'imink config lookup',
    );
    if (res.ok && typeof res.data.nso_version === 'string' && res.data.nso_version.length > 0) {
      return res.data.nso_version;
    }
  } catch {
    // Best-effort version lookup; fall back to bundled NSO version.
  }
  return DEFAULT_NSO_VERSION;
}

interface FTokenResult {
  f: string;
  timestamp: number | string;
  requestId: string;
  provider: FProviderKind;
}

async function requestFTokenFromEndpoint(
  fetchFn: typeof globalThis.fetch,
  endpointUrl: string,
  provider: FProviderKind,
  idToken: string,
): Promise<FTokenResult> {
  const res = await fetchJson(
    fetchFn,
    endpointUrl,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': USER_AGENT_APP,
      },
      // Privacy invariant: transmit ONLY short-lived JWT id_token + hash_method, never session_token.
      body: JSON.stringify({
        token: idToken,
        hash_method: 1,
      }),
    },
    `f-provider (${provider})`,
  );

  const f = res.data.f;
  const timestamp = res.data.timestamp;
  const requestId = res.data.request_id;
  if (
    !res.ok ||
    typeof f !== 'string' ||
    f.length === 0 ||
    (typeof timestamp !== 'number' && typeof timestamp !== 'string') ||
    typeof requestId !== 'string' ||
    requestId.length === 0
  ) {
    throw new NintendoAuthError(
      'transient',
      `f-token provider (${provider}) returned HTTP ${res.status}.`,
    );
  }

  return { f, timestamp, requestId, provider };
}

async function generateFToken(
  fetchFn: typeof globalThis.fetch,
  idToken: string,
  customFProviderUrl: string | null,
): Promise<FTokenResult> {
  if (customFProviderUrl) {
    return requestFTokenFromEndpoint(fetchFn, customFProviderUrl, 'custom', idToken);
  }

  try {
    return await requestFTokenFromEndpoint(fetchFn, IMINK_F_URL, 'imink', idToken);
  } catch {
    try {
      return await requestFTokenFromEndpoint(fetchFn, NXAPI_FALLBACK_F_URL, 'nxapi-znca-api', idToken);
    } catch (fallbackError) {
      throw new NintendoAuthError(
        'transient',
        `All f-token providers failed (imink and nxapi-znca-api unavailable). Your session_token is preserved — retry later. (${fallbackError instanceof Error ? fallbackError.message : 'Outage'})`,
      );
    }
  }
}

/**
 * Authenticates Coral /v3/Account/Login using an existing Watcher Account session_token.
 * Distinguishes genuine invalid_grant rejections from transient f-provider/network outages.
 */
export async function authenticateCoralSession(
  fetchFn: typeof globalThis.fetch,
  sessionToken: string,
  customFProviderUrl: string | null,
  nowMs: number,
): Promise<PersistedAuthSession> {
  const tokenRes = await fetchJson(
    fetchFn,
    'https://accounts.nintendo.com/connect/1.0.0/api/token',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': USER_AGENT_APP,
      },
      body: JSON.stringify({
        client_id: NINTENDO_CLIENT_ID,
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer-session-token',
        session_token: sessionToken,
      }),
    },
    'Nintendo token refresh',
  );

  if (!tokenRes.ok) {
    if (tokenRes.data.error === 'invalid_grant') {
      throw new NintendoAuthError(
        'invalid_grant',
        'Nintendo rejected the Watcher Account Auth Session (invalid_grant).',
      );
    }
    throw new NintendoAuthError(
      'transient',
      `Nintendo /api/token failed transiently (HTTP ${tokenRes.status}).`,
    );
  }

  const idToken = tokenRes.data.id_token;
  const accessToken = tokenRes.data.access_token;
  if (typeof idToken !== 'string' || typeof accessToken !== 'string') {
    throw new NintendoAuthError('transient', 'Nintendo /api/token returned an incomplete payload.');
  }

  const userRes = await fetchJson(
    fetchFn,
    'https://api.accounts.nintendo.com/2.0.0/users/me',
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': USER_AGENT_APP,
      },
    },
    'Nintendo users/me',
  );

  if (!userRes.ok) {
    throw new NintendoAuthError('transient', `Nintendo users/me failed (HTTP ${userRes.status}).`);
  }

  const country = typeof userRes.data.country === 'string' ? userRes.data.country : null;
  const birthday = typeof userRes.data.birthday === 'string' ? userRes.data.birthday : null;
  const language = typeof userRes.data.language === 'string' ? userRes.data.language : null;
  if (!country || !birthday || !language) {
    throw new NintendoAuthError('transient', 'Nintendo users/me profile is missing required fields.');
  }

  const watcherAccount: WatcherAccountSummary = {
    country,
    language,
    displayName: typeof userRes.data.nickname === 'string' ? userRes.data.nickname : null,
  };

  const nsoVersion = await resolveNsoVersion(fetchFn, customFProviderUrl);
  const fResult = await generateFToken(fetchFn, idToken, customFProviderUrl);

  const coralRes = await fetchJson(
    fetchFn,
    'https://api-lp1.znc.srv.nintendo.net/v3/Account/Login',
    {
      method: 'POST',
      headers: {
        'X-Platform': 'Android',
        'X-ProductVersion': nsoVersion,
        'User-Agent': `com.nintendo.znca/${nsoVersion} (Android/11)`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        parameter: {
          naIdToken: idToken,
          naBirthday: birthday,
          naCountry: country,
          language,
          timestamp: fResult.timestamp,
          requestId: fResult.requestId,
          f: fResult.f,
        },
      }),
    },
    'Nintendo Coral /v3/Account/Login',
  );

  const coralStatus = coralRes.data.status;
  const resultObj =
    coralRes.data.result && typeof coralRes.data.result === 'object'
      ? (coralRes.data.result as Record<string, unknown>)
      : null;
  const credentialObj =
    resultObj?.webApiServerCredential && typeof resultObj.webApiServerCredential === 'object'
      ? (resultObj.webApiServerCredential as Record<string, unknown>)
      : null;
  const coralAccessToken = credentialObj?.accessToken;
  const expiresInSec = typeof credentialObj?.expiresIn === 'number' ? credentialObj.expiresIn : 7200;

  if (
    !coralRes.ok ||
    (typeof coralStatus === 'number' && coralStatus !== 0) ||
    typeof coralAccessToken !== 'string' ||
    coralAccessToken.length === 0
  ) {
    throw new NintendoAuthError(
      'transient',
      `Coral /v3/Account/Login failed (HTTP ${coralRes.status}, status ${String(coralStatus ?? 'unknown')}). Your session_token is preserved.`,
    );
  }

  return {
    sessionToken,
    coralAccessToken,
    coralTokenExpiresAtMs: nowMs + expiresInSec * 1000,
    activeFProvider: fResult.provider,
    watcherAccount,
    nsoVersion,
  };
}
