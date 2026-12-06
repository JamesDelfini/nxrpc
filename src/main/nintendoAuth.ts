import crypto from 'node:crypto';
import { DEFAULT_NSO_VERSION, NXRPC_USER_AGENT } from '../shared/constants';
import type { WatcherAccountSummary } from '../shared/types';
import {
  fetchZncaNsoVersion,
  postCoralEncryptedJson,
  requestZncaEncryptedTokenLogin,
  ZncaApiError,
  type ZncaRequestContext,
} from './nintendoZncaClient';
import type { PersistedAuthSession } from './tokenVault';

export { DEFAULT_NSO_VERSION };

export const NINTENDO_CLIENT_ID = '71b963c1b7b6d119';
export const NINTENDO_REDIRECT_SCHEME = `npf${NINTENDO_CLIENT_ID}`;
export const NINTENDO_REDIRECT_URI = `${NINTENDO_REDIRECT_SCHEME}://auth`;
export const OAUTH_PARTITION = 'persist:nintendo-auth' as const;

const CORAL_V4_LOGIN_URL = 'https://api-lp1.znc.srv.nintendo.net/v4/Account/Login';
const CORAL_V4_GET_TOKEN_URL = 'https://api-lp1.znc.srv.nintendo.net/v4/Account/GetToken';
const USER_AGENT_APP = NXRPC_USER_AGENT;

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
  url.searchParams.set('scope', 'openid user user.birthday user.screenName');
  url.searchParams.set('session_token_code_challenge', challenge);
  url.searchParams.set('session_token_code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  url.searchParams.set('theme', 'login_form');

  return { state, codeVerifier, authorizeUrl: url.toString() };
}

export function isNintendoProtocolUrl(url: string): boolean {
  return url.trim().toLowerCase().startsWith(`${NINTENDO_REDIRECT_SCHEME}://`);
}

export function isOAuthRedirectUrl(url: string): boolean {
  return url.trim().toLowerCase().startsWith(NINTENDO_REDIRECT_URI);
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

function extractJwtSubject(idToken: string): string {
  const parts = idToken.split('.');
  if (parts.length < 2) {
    return '';
  }
  try {
    const decoded = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as {
      sub?: unknown;
    };
    return typeof decoded.sub === 'string' ? decoded.sub : '';
  } catch {
    return '';
  }
}

export interface CoralAuthOptions {
  renewWithGetToken?: boolean;
}

/**
 * Authenticates Coral `/v4/Account/Login` (or renews via `/v4/Account/GetToken`) using an existing
 * Watcher Account `session_token` and binary request/response encryption via `nxapi-znca-api`.
 * Distinguishes genuine `invalid_grant` rejections from transient provider/network outages.
 */
export async function authenticateCoralSession(
  zncaContext: ZncaRequestContext,
  sessionToken: string,
  nowMs: number,
  options: CoralAuthOptions = {},
): Promise<PersistedAuthSession> {
  const fetchFn = zncaContext.fetchFn;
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
  const language = typeof userRes.data.language === 'string' ? userRes.data.language : null;
  if (!country || !language) {
    throw new NintendoAuthError('transient', 'Nintendo users/me profile is missing required fields.');
  }

  const naId =
    typeof userRes.data.id === 'string' && userRes.data.id.length > 0
      ? userRes.data.id
      : extractJwtSubject(idToken);

  const watcherAccount: WatcherAccountSummary = {
    country,
    language,
    displayName: typeof userRes.data.nickname === 'string' ? userRes.data.nickname : null,
  };

  let nsoVersion: string;
  let encryptedRequestBytes: Uint8Array;
  let providerKind: PersistedAuthSession['activeFProvider'];
  const coralUrl = options.renewWithGetToken ? CORAL_V4_GET_TOKEN_URL : CORAL_V4_LOGIN_URL;
  const parameter: Record<string, unknown> = options.renewWithGetToken
    ? { timestamp: 0, f: '', requestId: '', naIdToken: idToken }
    : { naIdToken: idToken, language, timestamp: 0, requestId: '', f: '' };

  try {
    nsoVersion = await fetchZncaNsoVersion(zncaContext);
    const loginPayload = await requestZncaEncryptedTokenLogin(zncaContext, {
      idToken,
      naId,
      coralUrl,
      parameter,
      nsoVersion,
    });
    encryptedRequestBytes = loginPayload.encryptedRequestBytes;
    providerKind = loginPayload.providerKind;
  } catch (error) {
    if (error instanceof ZncaApiError) {
      throw new NintendoAuthError('transient', error.message);
    }
    throw error;
  }

  let coralHttpStatus: number;
  let coralData: Record<string, unknown> | null;
  try {
    const coralRes = await postCoralEncryptedJson(zncaContext, {
      coralUrl,
      coralToken: null,
      bodyBytes: encryptedRequestBytes,
      nsoVersion,
      language,
    });
    coralHttpStatus = coralRes.httpStatus;
    coralData = coralRes.payload;
  } catch (error) {
    if (error instanceof ZncaApiError) {
      throw new NintendoAuthError('transient', error.message);
    }
    throw new NintendoAuthError(
      'transient',
      `Nintendo Coral ${options.renewWithGetToken ? '/v4/Account/GetToken' : '/v4/Account/Login'} failed (${error instanceof Error ? error.message : 'Network error'}). Your session_token is preserved.`,
    );
  }

  const coralStatus = coralData?.status;
  const resultObj =
    coralData?.result && typeof coralData.result === 'object'
      ? (coralData.result as Record<string, unknown>)
      : null;
  const credentialObj =
    resultObj?.webApiServerCredential && typeof resultObj.webApiServerCredential === 'object'
      ? (resultObj.webApiServerCredential as Record<string, unknown>)
      : null;
  const coralAccessToken = credentialObj?.accessToken;
  const expiresInSec = typeof credentialObj?.expiresIn === 'number' ? credentialObj.expiresIn : 7200;

  if (
    coralHttpStatus < 200 ||
    coralHttpStatus >= 300 ||
    (typeof coralStatus === 'number' && coralStatus !== 0) ||
    typeof coralAccessToken !== 'string' ||
    coralAccessToken.length === 0
  ) {
    const endpointLabel = options.renewWithGetToken ? '/v4/Account/GetToken' : '/v4/Account/Login';
    if (coralStatus === 9407) {
      throw new NintendoAuthError(
        'transient',
        `This Nintendo Account is not linked to a Nintendo Switch console profile (Coral status 9407, ${endpointLabel}). Link the Watcher Account once on a Switch or Switch 2 console (System Settings → Users → Link Nintendo Account), then press Retry Sign-In. Your session_token is preserved.`,
      );
    }
    const upgradeHint = coralStatus === 9427 ? ' (NSO version mismatch — retry or update)' : '';
    throw new NintendoAuthError(
      'transient',
      `Coral ${endpointLabel} failed (HTTP ${coralHttpStatus}, status ${String(coralStatus ?? 'unknown')}${upgradeHint}). Your session_token is preserved.`,
    );
  }

  return {
    sessionToken,
    coralAccessToken,
    coralTokenExpiresAtMs: nowMs + expiresInSec * 1000,
    activeFProvider: providerKind,
    watcherAccount,
    nsoVersion,
  };
}
