import {
  DEFAULT_NSO_VERSION,
  NXAPI_ZNCA_API_BASE_URL,
  NXAPI_ZNCA_CLIENT_VERSION,
  NXRPC_USER_AGENT,
} from '../shared/constants';
import type { FProviderKind } from '../shared/types';
import { NxapiAuthError, type NxapiAuthClient } from './nxapiAuthClient';

const REQUEST_TIMEOUT_MS = 12_000;

export interface ZncaProviderResolution {
  kind: FProviderKind;
  baseUrl: string;
}

export interface ZncaRequestContext {
  fetchFn: typeof globalThis.fetch;
  customUrl: string | null;
  nxapiAuthClientId: string | null;
  consentAccepted: boolean;
  nxapiAuthClient: NxapiAuthClient;
}

export class ZncaApiError extends Error {
  readonly code: 'consent_required' | 'missing_client_id' | 'transient';

  constructor(code: 'consent_required' | 'missing_client_id' | 'transient', message: string) {
    super(message);
    this.name = 'ZncaApiError';
    this.code = code;
  }
}

/** Resolves either the hosted nxapi-znca-api base URL or a self-hosted base URL. */
export function resolveZncaProvider(customUrl: string | null): ZncaProviderResolution {
  if (!customUrl) {
    return { kind: 'nxapi-znca-api', baseUrl: NXAPI_ZNCA_API_BASE_URL };
  }
  const trimmed = customUrl.trim().replace(/\/+$/, '');
  const baseUrl = trimmed.endsWith('/f') ? trimmed.slice(0, -2) : trimmed;
  return { kind: 'custom', baseUrl };
}

function assertConsentIfHosted(context: ZncaRequestContext): ZncaProviderResolution {
  const provider = resolveZncaProvider(context.customUrl);
  if (provider.kind === 'nxapi-znca-api' && !context.consentAccepted) {
    throw new ZncaApiError(
      'consent_required',
      'Please accept the nxapi-znca-api data-sharing disclosure before signing in or syncing via the hosted service. Your session_token is preserved.',
    );
  }
  return provider;
}

function buildZncaHeaders(
  nsoVersion: string | null,
  bearerToken: string | null,
  extraHeaders: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': NXRPC_USER_AGENT,
    'X-znca-Platform': 'Android',
    'X-znca-Client-Version': NXAPI_ZNCA_CLIENT_VERSION,
    ...extraHeaders,
  };
  if (nsoVersion) {
    headers['X-znca-Version'] = nsoVersion;
  }
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  return headers;
}

async function fetchZncaWithBearerRetry(
  context: ZncaRequestContext,
  endpointPath: string,
  options: {
    method: 'GET' | 'POST';
    nsoVersion: string | null;
    headers?: Record<string, string>;
    body?: string;
    label: string;
  },
): Promise<{ status: number; text: string; provider: ZncaProviderResolution }> {
  const provider = assertConsentIfHosted(context);
  const url = `${provider.baseUrl}${endpointPath}`;

  const executeAttempt = async (): Promise<Response> => {
    let bearerToken: string | null = null;
    try {
      bearerToken = await context.nxapiAuthClient.getBearerToken(
        provider.baseUrl,
        context.nxapiAuthClientId,
      );
    } catch (error) {
      if (error instanceof NxapiAuthError) {
        throw new ZncaApiError(
          error.kind === 'missing_client_id' ? 'missing_client_id' : 'transient',
          error.message,
        );
      }
      throw error;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await context.fetchFn(url, {
        method: options.method,
        headers: buildZncaHeaders(options.nsoVersion, bearerToken, options.headers),
        body: options.body,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new ZncaApiError('transient', `${options.label} timed out. Your session_token is preserved.`);
      }
      throw new ZncaApiError(
        'transient',
        `${options.label} could not be reached. Your session_token is preserved.`,
      );
    } finally {
      clearTimeout(timeout);
    }
  };

  let response = await executeAttempt();
  const wwwAuth = response.headers.get('www-authenticate') ?? '';
  if (response.status === 401 && /invalid_token/i.test(wwwAuth)) {
    context.nxapiAuthClient.invalidateAccessToken(provider.baseUrl, context.nxapiAuthClientId);
    response = await executeAttempt();
  }

  return {
    status: response.status,
    text: await response.text(),
    provider,
  };
}

function parseJsonSafe(rawText: string): Record<string, unknown> | null {
  try {
    return JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Queries `/config` on the configured znca service to keep `X-ProductVersion` current. */
export async function fetchZncaNsoVersion(context: ZncaRequestContext): Promise<string> {
  try {
    const res = await fetchZncaWithBearerRetry(context, '/config', {
      method: 'GET',
      nsoVersion: null,
      headers: { Accept: 'application/json' },
      label: 'znca config lookup',
    });
    if (res.status >= 200 && res.status < 300) {
      const parsed = parseJsonSafe(res.text);
      if (typeof parsed?.nso_version === 'string' && /^\d+\.\d+\.\d+/.test(parsed.nso_version)) {
        return parsed.nso_version;
      }
    }
  } catch (error) {
    if (error instanceof ZncaApiError && error.code !== 'transient') {
      throw error;
    }
  }
  return DEFAULT_NSO_VERSION;
}

/**
 * Calls `/f` on the configured znca service and produces encrypted Coral v4 request bytes
 * (directly from `encrypted_token_request` when present, or via `/encrypt-request`).
 */
export async function requestZncaEncryptedTokenLogin(
  context: ZncaRequestContext,
  params: {
    idToken: string;
    naId: string;
    coralUrl: string;
    parameter: Record<string, unknown>;
    nsoVersion: string;
  },
): Promise<{ encryptedRequestBytes: Uint8Array; providerKind: FProviderKind }> {
  const res = await fetchZncaWithBearerRetry(context, '/f', {
    method: 'POST',
    nsoVersion: params.nsoVersion,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      hash_method: '1',
      token: params.idToken,
      na_id: params.naId,
      encrypt_token_request: {
        url: params.coralUrl,
        parameter: params.parameter,
      },
    }),
    label: 'znca f-token provider',
  });

  const parsed = parseJsonSafe(res.text);
  if (res.status < 200 || res.status >= 300 || !parsed) {
    const hint =
      res.status === 401
        ? 'znca f-token provider returned HTTP 401 (check your nxapi-auth Client ID).'
        : `znca f-token provider returned HTTP ${res.status}.`;
    throw new ZncaApiError('transient', `${hint} Your session_token is preserved.`);
  }

  if (typeof parsed.encrypted_token_request === 'string' && parsed.encrypted_token_request.length > 0) {
    return {
      encryptedRequestBytes: new Uint8Array(Buffer.from(parsed.encrypted_token_request, 'base64')),
      providerKind: res.provider.kind,
    };
  }

  const fValue = typeof parsed.f === 'string' ? parsed.f : '';
  const timestamp = parsed.timestamp;
  const requestId = typeof parsed.request_id === 'string' ? parsed.request_id : '';
  if (!fValue || timestamp === undefined || !requestId) {
    throw new ZncaApiError(
      'transient',
      'znca f-token provider returned an incomplete payload. Your session_token is preserved.',
    );
  }

  const plaintextPayload = JSON.stringify({
    parameter: {
      ...params.parameter,
      f: fValue,
      timestamp,
      requestId,
    },
  });
  const encryptedRequestBytes = await encryptZncaCoralRequest(context, {
    coralUrl: params.coralUrl,
    coralToken: null,
    data: plaintextPayload,
    nsoVersion: params.nsoVersion,
  });
  return { encryptedRequestBytes, providerKind: res.provider.kind };
}

/** Encrypts a Coral v4 JSON payload via `/encrypt-request` (returning decoded binary bytes). */
export async function encryptZncaCoralRequest(
  context: ZncaRequestContext,
  params: {
    coralUrl: string;
    coralToken: string | null;
    data: string;
    nsoVersion: string;
  },
): Promise<Uint8Array> {
  const res = await fetchZncaWithBearerRetry(context, '/encrypt-request', {
    method: 'POST',
    nsoVersion: params.nsoVersion,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      url: params.coralUrl,
      token: params.coralToken,
      data: params.data,
    }),
    label: 'znca encrypt-request',
  });

  const parsed = parseJsonSafe(res.text);
  if (res.status < 200 || res.status >= 300 || typeof parsed?.data !== 'string' || parsed.data.length === 0) {
    throw new ZncaApiError(
      'transient',
      `znca encrypt-request failed (HTTP ${res.status}). Your session_token is preserved.`,
    );
  }

  return new Uint8Array(Buffer.from(parsed.data, 'base64url'));
}

/** Decrypts binary Coral v4 response bytes via `/decrypt-response`. */
export async function decryptZncaCoralResponse(
  context: ZncaRequestContext,
  params: {
    encryptedBytes: Uint8Array;
    nsoVersion: string;
  },
): Promise<Record<string, unknown>> {
  const res = await fetchZncaWithBearerRetry(context, '/decrypt-response', {
    method: 'POST',
    nsoVersion: params.nsoVersion,
    headers: { 'Content-Type': 'application/json', Accept: 'text/plain' },
    body: JSON.stringify({
      data: Buffer.from(params.encryptedBytes).toString('base64'),
    }),
    label: 'znca decrypt-response',
  });

  if (res.status < 200 || res.status >= 300) {
    throw new ZncaApiError(
      'transient',
      `znca decrypt-response failed (HTTP ${res.status}).`,
    );
  }

  const parsed = parseJsonSafe(res.text);
  if (!parsed) {
    throw new ZncaApiError('transient', 'znca decrypt-response returned malformed JSON.');
  }
  return parsed;
}

/** Sends an encrypted binary Coral v4 request and parses or decrypts the JSON response. */
export async function postCoralEncryptedJson(
  context: ZncaRequestContext,
  options: {
    coralUrl: string;
    coralToken: string | null;
    bodyBytes: Uint8Array;
    nsoVersion: string;
    language?: string;
  },
): Promise<{
  httpStatus: number;
  retryAfterHeader: string | null;
  payload: Record<string, unknown> | null;
}> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    Accept: 'application/octet-stream,application/json',
    'X-Platform': 'Android',
    'X-ProductVersion': options.nsoVersion,
    'User-Agent': `com.nintendo.znca/${options.nsoVersion}(Android/12)`,
    'Accept-Language': options.language || 'en-US',
  };
  if (options.coralToken) {
    headers.Authorization = `Bearer ${options.coralToken}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let coralRes: Response;
  try {
    coralRes = await context.fetchFn(options.coralUrl, {
      method: 'POST',
      headers,
      body: Buffer.from(options.bodyBytes),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  const retryAfterHeader = coralRes.headers?.get?.('retry-after') ?? null;
  const rawBytes = new Uint8Array(await coralRes.arrayBuffer());
  if (rawBytes.length === 0) {
    return { httpStatus: coralRes.status, retryAfterHeader, payload: null };
  }

  // Nintendo returns unencrypted JSON on some pre-decryption error responses (e.g. 9427 / 401).
  if (rawBytes[0] === 0x7b) {
    const plainCandidate = parseJsonSafe(Buffer.from(rawBytes).toString('utf8'));
    if (plainCandidate) {
      return { httpStatus: coralRes.status, retryAfterHeader, payload: plainCandidate };
    }
  }

  const decrypted = await decryptZncaCoralResponse(context, {
    encryptedBytes: rawBytes,
    nsoVersion: options.nsoVersion,
  });
  return { httpStatus: coralRes.status, retryAfterHeader, payload: decrypted };
}
