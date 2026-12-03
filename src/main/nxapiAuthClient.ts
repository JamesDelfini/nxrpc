import { NXRPC_USER_AGENT } from '../shared/constants';

export type NxapiAuthErrorKind = 'missing_client_id' | 'transient';

export class NxapiAuthError extends Error {
  readonly kind: NxapiAuthErrorKind;

  constructor(kind: NxapiAuthErrorKind, message: string) {
    super(message);
    this.name = 'NxapiAuthError';
    this.kind = kind;
  }
}

interface DiscoveredAuthMetadata {
  requiresAuth: boolean;
  tokenEndpoint: string | null;
}

interface CachedTokenEntry {
  accessToken: string;
  refreshToken: string | null;
  expiresAtMs: number;
}

const REQUEST_TIMEOUT_MS = 12_000;
const TOKEN_REFRESH_LEEWAY_MS = 30_000;
const NXAPI_AUTH_SCOPE = 'ca:gf ca:er ca:dr';

function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '');
}

async function fetchJsonWithTimeout(
  fetchFn: typeof globalThis.fetch,
  url: string,
  init: RequestInit,
  label: string,
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchFn(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    if (text.trim().length > 0) {
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = null;
      }
    }
    return { status: response.status, json };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new NxapiAuthError('transient', `${label} timed out. Your session_token is preserved.`);
    }
    throw new NxapiAuthError(
      'transient',
      `${label} could not be reached. Your session_token is preserved.`,
    );
  } finally {
    clearTimeout(timeout);
  }
}

function buildWellKnownUrl(targetUrl: URL, wellKnownPrefix: string): string {
  const pathSuffix = targetUrl.pathname === '/' ? '' : targetUrl.pathname.replace(/\/+$/, '');
  return `${targetUrl.origin}/.well-known/${wellKnownPrefix}${pathSuffix}`;
}

/**
 * Clean-room in-memory OAuth 2.0 discovery & token client for nxapi-znca-api.
 * Never persists bearer or refresh tokens to disk and skips auth automatically
 * when a custom self-hosted znca URL returns HTTP 404 for protected-resource metadata.
 */
export class NxapiAuthClient {
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly nowFn: () => number;
  private readonly discoveryCache = new Map<string, DiscoveredAuthMetadata>();
  private readonly tokenCache = new Map<string, CachedTokenEntry>();

  constructor(fetchFn: typeof globalThis.fetch, nowFn: () => number = () => Date.now()) {
    this.fetchFn = fetchFn;
    this.nowFn = nowFn;
  }

  /** Clears cached discovery and in-memory tokens (called on credential change or sign-out). */
  clearCache(): void {
    this.discoveryCache.clear();
    this.tokenCache.clear();
  }

  /** Drops only the cached access_token for re-issue after HTTP 401 invalid_token. */
  invalidateAccessToken(baseUrl: string, clientId: string | null): void {
    if (!clientId) {
      return;
    }
    const normalizedBase = normalizeBaseUrl(baseUrl);
    const discovery = this.discoveryCache.get(normalizedBase);
    if (!discovery?.tokenEndpoint) {
      return;
    }
    const cacheKey = `${discovery.tokenEndpoint}::${clientId}`;
    const existing = this.tokenCache.get(cacheKey);
    if (existing) {
      this.tokenCache.set(cacheKey, { ...existing, expiresAtMs: 0 });
    }
  }

  /** Returns an in-memory Bearer token when the target znca server requires nxapi-auth. */
  async getBearerToken(baseUrl: string, clientId: string | null): Promise<string | null> {
    const normalizedBase = normalizeBaseUrl(baseUrl);
    const discovery = await this.discover(normalizedBase);
    if (!discovery.requiresAuth || !discovery.tokenEndpoint) {
      return null;
    }

    const trimmedClientId = typeof clientId === 'string' ? clientId.trim() : '';
    if (trimmedClientId.length === 0) {
      throw new NxapiAuthError(
        'missing_client_id',
        'nxapi-auth Client ID is required for nxapi-znca-api. Enter your Public Client ID in Setup or Settings, or configure a custom self-hosted URL. Your session_token is preserved.',
      );
    }

    const cacheKey = `${discovery.tokenEndpoint}::${trimmedClientId}`;
    const nowMs = this.nowFn();
    const cached = this.tokenCache.get(cacheKey);
    if (cached && cached.accessToken.length > 0 && nowMs < cached.expiresAtMs - TOKEN_REFRESH_LEEWAY_MS) {
      return cached.accessToken;
    }

    if (cached?.refreshToken) {
      const refreshed = await this.requestTokenGrant(discovery.tokenEndpoint, trimmedClientId, {
        grant_type: 'refresh_token',
        refresh_token: cached.refreshToken,
        client_id: trimmedClientId,
        scope: NXAPI_AUTH_SCOPE,
      });
      if (refreshed) {
        this.tokenCache.set(cacheKey, refreshed);
        return refreshed.accessToken;
      }
    }

    const issued = await this.requestTokenGrant(discovery.tokenEndpoint, trimmedClientId, {
      grant_type: 'client_credentials',
      client_id: trimmedClientId,
      scope: NXAPI_AUTH_SCOPE,
    });
    if (!issued) {
      throw new NxapiAuthError(
        'transient',
        'nxapi-auth rejected the OAuth 2.0 client_credentials token request. Verify your Public Client ID in Setup or Settings. Your session_token is preserved.',
      );
    }
    this.tokenCache.set(cacheKey, issued);
    return issued.accessToken;
  }

  private async discover(normalizedBase: string): Promise<DiscoveredAuthMetadata> {
    const existing = this.discoveryCache.get(normalizedBase);
    if (existing) {
      return existing;
    }

    const targetUrl = new URL(normalizedBase);
    const headers = { Accept: 'application/json', 'User-Agent': NXRPC_USER_AGENT };
    const rootUrl = `${targetUrl.origin}/.well-known/oauth-protected-resource`;
    let resourceRes = await fetchJsonWithTimeout(
      this.fetchFn,
      rootUrl,
      { method: 'GET', headers },
      'nxapi-znca-api OAuth protected-resource discovery',
    );

    if (resourceRes.status === 404 && targetUrl.pathname !== '/' && targetUrl.pathname !== '') {
      const scopedUrl = buildWellKnownUrl(targetUrl, 'oauth-protected-resource');
      const scopedRes = await fetchJsonWithTimeout(
        this.fetchFn,
        scopedUrl,
        { method: 'GET', headers },
        'nxapi-znca-api OAuth protected-resource discovery',
      );
      if (scopedRes.status !== 404) {
        resourceRes = scopedRes;
      }
    }

    if (resourceRes.status === 404) {
      const unauthMeta: DiscoveredAuthMetadata = { requiresAuth: false, tokenEndpoint: null };
      this.discoveryCache.set(normalizedBase, unauthMeta);
      return unauthMeta;
    }

    if (resourceRes.status < 200 || resourceRes.status >= 300 || !resourceRes.json) {
      throw new NxapiAuthError(
        'transient',
        `nxapi-znca-api OAuth protected-resource discovery returned HTTP ${resourceRes.status}. Your session_token is preserved.`,
      );
    }

    const servers = Array.isArray(resourceRes.json.authorization_servers)
      ? resourceRes.json.authorization_servers.filter(
          (entry): entry is string => typeof entry === 'string' && entry.length > 0,
        )
      : [];
    if (servers.length === 0) {
      const unauthMeta: DiscoveredAuthMetadata = { requiresAuth: false, tokenEndpoint: null };
      this.discoveryCache.set(normalizedBase, unauthMeta);
      return unauthMeta;
    }

    const authServerUrl = new URL(servers[0]!);
    const asMetaUrl = buildWellKnownUrl(authServerUrl, 'oauth-authorization-server');
    const asRes = await fetchJsonWithTimeout(
      this.fetchFn,
      asMetaUrl,
      { method: 'GET', headers },
      'nxapi-auth authorization-server discovery',
    );
    const tokenEndpoint =
      typeof asRes.json?.token_endpoint === 'string' && asRes.json.token_endpoint.length > 0
        ? asRes.json.token_endpoint
        : null;
    if (asRes.status < 200 || asRes.status >= 300 || !tokenEndpoint) {
      throw new NxapiAuthError(
        'transient',
        `nxapi-auth authorization-server discovery failed (HTTP ${asRes.status}). Your session_token is preserved.`,
      );
    }

    const meta: DiscoveredAuthMetadata = { requiresAuth: true, tokenEndpoint };
    this.discoveryCache.set(normalizedBase, meta);
    return meta;
  }

  private async requestTokenGrant(
    tokenEndpoint: string,
    _clientId: string,
    params: Record<string, string>,
  ): Promise<CachedTokenEntry | null> {
    const form = new URLSearchParams(params);
    const res = await fetchJsonWithTimeout(
      this.fetchFn,
      tokenEndpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': NXRPC_USER_AGENT,
        },
        body: form.toString(),
      },
      'nxapi-auth token request',
    );

    if (res.status < 200 || res.status >= 300 || !res.json) {
      const oauthError = typeof res.json?.error === 'string' ? res.json.error : null;
      if (params.grant_type === 'refresh_token') {
        return null;
      }
      const desc =
        typeof res.json?.error_description === 'string' && res.json.error_description.length > 0
          ? res.json.error_description
          : oauthError ?? `HTTP ${res.status}`;
      throw new NxapiAuthError(
        'transient',
        `nxapi-auth token request failed (${desc}). Check your Client ID in Setup or Settings. Your session_token is preserved.`,
      );
    }

    const accessToken = typeof res.json.access_token === 'string' ? res.json.access_token : '';
    if (accessToken.length === 0) {
      return null;
    }
    const refreshToken =
      typeof res.json.refresh_token === 'string' && res.json.refresh_token.length > 0
        ? res.json.refresh_token
        : null;
    const expiresInSec =
      typeof res.json.expires_in === 'number' && Number.isFinite(res.json.expires_in)
        ? Math.max(60, res.json.expires_in)
        : 3600;

    return {
      accessToken,
      refreshToken,
      expiresAtMs: this.nowFn() + expiresInSec * 1000,
    };
  }
}
