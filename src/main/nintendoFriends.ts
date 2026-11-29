import type {
  ConsolePlatform,
  OnlinePresenceState,
  PresenceSnapshot,
  SanitizedFriendEntry,
  SanitizedFriendGame,
} from '../shared/types';
import { DEFAULT_NSO_VERSION } from './nintendoAuth';

const CORAL_FRIEND_LIST_URL = 'https://api-lp1.znc.srv.nintendo.net/v3/Friend/List';
const VALID_ONLINE_STATES = new Set<OnlinePresenceState>(['PLAYING', 'ONLINE', 'INACTIVE', 'OFFLINE']);

export type FriendListErrorKind =
  | 'coral_token_expired'
  | 'f_provider_unavailable'
  | 'transient';

export interface CoralFriendListErrorDetails {
  statusCode?: number | null;
  retryAfterMs?: number | null;
  isBackoffEligible?: boolean;
}

export class CoralFriendListError extends Error {
  readonly kind: FriendListErrorKind;
  readonly statusCode: number | null;
  readonly retryAfterMs: number | null;
  readonly isBackoffEligible: boolean;

  constructor(
    kind: FriendListErrorKind,
    message: string,
    details: CoralFriendListErrorDetails = {},
  ) {
    super(message);
    this.name = 'CoralFriendListError';
    this.kind = kind;
    this.statusCode = details.statusCode ?? null;
    this.retryAfterMs = details.retryAfterMs ?? null;
    this.isBackoffEligible = details.isBackoffEligible ?? false;
  }
}

/** Parses an HTTP Retry-After header (delay-seconds or HTTP-date) into milliseconds. */
export function parseRetryAfterMs(headerValue: string | null, nowMs: number): number | null {
  if (!headerValue) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null;
  }
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    const deltaMs = parsedDateMs - nowMs;
    return deltaMs > 0 ? Math.round(deltaMs) : null;
  }
  return null;
}

function asNonEmptyStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function asFiniteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseOnlineState(value: unknown): OnlinePresenceState {
  if (typeof value === 'string' && VALID_ONLINE_STATES.has(value as OnlinePresenceState)) {
    return value as OnlinePresenceState;
  }
  return 'OFFLINE';
}

function parseConsolePlatform(value: unknown): ConsolePlatform | null {
  if (value === 'Switch 2') return 'Switch 2';
  if (value === 'Switch' || value === 'NX') return 'Switch';
  return null;
}

/**
 * Projects a raw Coral game object strictly onto allowlisted fields.
 * Intentionally excludes `totalPlayTime`, `firstPlayedAt`, and all unknown metadata.
 */
function sanitizeFriendGame(rawGame: unknown): SanitizedFriendGame | null {
  if (!rawGame || typeof rawGame !== 'object' || Array.isArray(rawGame)) {
    return null;
  }
  const game = rawGame as Record<string, unknown>;
  const name = asNonEmptyStringOrNull(game.name);
  if (!name) {
    return null;
  }
  return {
    name,
    imageUri: asNonEmptyStringOrNull(game.imageUri),
    shopUri: asNonEmptyStringOrNull(game.shopUri),
    sysDescription: asNonEmptyStringOrNull(game.sysDescription),
  };
}

/**
 * Strips `totalPlayTime`, `firstPlayedAt`, and all non-allowlisted fields immediately during
 * Coral `/v3/Friend/List` response parsing before creating any friend entry or `Presence Snapshot`.
 */
export function sanitizeFriendListPayload(rawPayload: unknown): SanitizedFriendEntry[] {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return [];
  }
  const payload = rawPayload as Record<string, unknown>;
  const result =
    payload.result && typeof payload.result === 'object' && !Array.isArray(payload.result)
      ? (payload.result as Record<string, unknown>)
      : null;
  const rawFriends = Array.isArray(result?.friends) ? result.friends : [];

  const sanitized: SanitizedFriendEntry[] = [];
  for (const rawEntry of rawFriends) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const nsaId = asNonEmptyStringOrNull(entry.nsaId);
    if (!nsaId) {
      continue;
    }
    const rawPresence =
      entry.presence && typeof entry.presence === 'object' && !Array.isArray(entry.presence)
        ? (entry.presence as Record<string, unknown>)
        : {};

    sanitized.push({
      nsaId,
      name: asNonEmptyStringOrNull(entry.name) ?? 'Switch Profile',
      imageUri: asNonEmptyStringOrNull(entry.imageUri),
      presence: {
        state: parseOnlineState(rawPresence.state),
        updatedAt: asFiniteNumberOrNull(rawPresence.updatedAt),
        logoutAt: asFiniteNumberOrNull(rawPresence.logoutAt),
        platform: parseConsolePlatform(rawPresence.platform),
        game: sanitizeFriendGame(rawPresence.game),
      },
    });
  }

  return sanitized;
}

/** Builds a sanitized `Presence Snapshot` from a sanitized profile entry. */
export function toPresenceSnapshot(entry: SanitizedFriendEntry, syncedAtMs: number): PresenceSnapshot {
  return {
    targetNsaId: entry.nsaId,
    targetName: entry.name,
    targetImageUri: entry.imageUri,
    state: entry.presence.state,
    platform: entry.presence.platform,
    game: entry.presence.game ? { ...entry.presence.game } : null,
    updatedAt: entry.presence.updatedAt,
    logoutAt: entry.presence.logoutAt,
    syncedAtMs,
  };
}

/** Fetches the Watcher Account's friend list from Coral `/v3/Friend/List` and sanitizes immediately. */
export async function fetchSanitizedFriendList(
  fetchFn: typeof globalThis.fetch,
  coralAccessToken: string,
  nsoVersion?: string | null,
  nowMs: number = Date.now(),
): Promise<SanitizedFriendEntry[]> {
  const version = nsoVersion && nsoVersion.length > 0 ? nsoVersion : DEFAULT_NSO_VERSION;
  let response: Response;
  try {
    response = await fetchFn(CORAL_FRIEND_LIST_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${coralAccessToken}`,
        'X-Platform': 'Android',
        'X-ProductVersion': version,
        'User-Agent': `com.nintendo.znca/${version} (Android/11)`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({}),
    });
  } catch (error) {
    throw new CoralFriendListError(
      'transient',
      `Failed to fetch friend list: ${error instanceof Error ? error.message : 'Network error'}`,
      { statusCode: null, retryAfterMs: null, isBackoffEligible: true },
    );
  }

  if (response.status === 401) {
    throw new CoralFriendListError('coral_token_expired', 'Coral access token expired (HTTP 401).', {
      statusCode: 401,
      isBackoffEligible: false,
    });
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

  const coralStatus = data.status;
  if (coralStatus === 9404) {
    throw new CoralFriendListError('coral_token_expired', 'Coral access token expired (status 9404).', {
      statusCode: response.status,
      isBackoffEligible: false,
    });
  }

  if (response.ok && typeof coralStatus === 'number' && coralStatus !== 0) {
    throw new CoralFriendListError(
      'f_provider_unavailable',
      `Polling paused: NSO app version mismatch or f-provider attestation error (Coral status ${coralStatus}). Your session_token is preserved — verify your f-provider settings and retry.`,
      {
        statusCode: response.status,
        isBackoffEligible: false,
      },
    );
  }

  const isRateLimitedOrServerError =
    response.status === 429 || (response.status >= 500 && response.status <= 599);

  if (!response.ok || (typeof coralStatus === 'number' && coralStatus !== 0)) {
    const retryAfterMs = isRateLimitedOrServerError
      ? parseRetryAfterMs(response.headers?.get?.('retry-after') ?? null, nowMs)
      : null;
    throw new CoralFriendListError(
      'transient',
      `Coral /v3/Friend/List failed (HTTP ${response.status}, status ${String(coralStatus ?? 'unknown')}).`,
      {
        statusCode: response.status,
        retryAfterMs,
        isBackoffEligible: isRateLimitedOrServerError || !response.ok,
      },
    );
  }

  return sanitizeFriendListPayload(data);
}
