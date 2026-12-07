import { DEFAULT_DISCORD_CLIENT_ID } from '../shared/constants';
import type { ActivityToggleSettings } from '../shared/types';
import type { DiscordTransport } from './discordTransport';
import { buildDiscordActivityInput, type SanitizedBasePresence } from './previewState';
import { normalizeDiscordClientId, type SettingsStore } from './settingsStore';
import { scheduleUnrefTimeout } from './timers';

const DISCORD_RECONNECT_INTERVAL_MS = 15_000;

export interface DiscordPublishContext {
  base: SanitizedBasePresence;
  settings: ActivityToggleSettings;
  canPublish: boolean;
}

export interface DiscordControllerDeps {
  discordTransport: DiscordTransport;
  settingsStore: SettingsStore;
  getPublishContext: () => DiscordPublishContext;
  onConnectivityChanged: (connected: boolean) => void;
  onStateChanged: () => void;
}

export interface DiscordController {
  init: (persistedClientId: string | null) => Promise<void>;
  isConnected: () => boolean;
  hasPublished: () => boolean;
  getClientId: () => string | null;
  setClientId: (rawClientId: string | null) => Promise<void>;
  syncActivity: (options?: { forceClear?: boolean }) => Promise<void>;
  clearPresence: () => Promise<void>;
  resetPublishedFlag: () => void;
  dispose: () => void;
}

/**
 * Manages Discord IPC connectivity using the built-in default `nxrpc` Discord Application ID
 * (with an optional single custom Discord Client ID override), a 15-second auto-reconnect loop,
 * and sanitized SET_ACTIVITY publishing.
 */
export function createDiscordController(deps: DiscordControllerDeps): DiscordController {
  let disposed = false;
  let hasPublishedActivity = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribeDisconnect: (() => void) | null = null;
  let customClientId: string | null = null;
  let connectedClientId: string | null = null;
  let pendingReconnectClientId: string | null = null;

  const getDesiredClientId = (): string => customClientId ?? DEFAULT_DISCORD_CLIENT_ID;

  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    pendingReconnectClientId = null;
  };

  const clearPresence = async (): Promise<void> => {
    hasPublishedActivity = false;
    if (deps.discordTransport.isConnected()) {
      await deps.discordTransport.clearActivity().catch(() => {});
    }
  };

  let attemptConnect!: (explicitClientId?: string) => Promise<void>;

  const scheduleReconnect = (): void => {
    clearReconnectTimer();
    const desired = getDesiredClientId();
    if (disposed || !deps.discordTransport.connect || deps.discordTransport.isConnected()) {
      return;
    }
    pendingReconnectClientId = desired;
    reconnectTimer = scheduleUnrefTimeout(() => {
      reconnectTimer = null;
      pendingReconnectClientId = null;
      if (!disposed) {
        void attemptConnect();
      }
    }, DISCORD_RECONNECT_INTERVAL_MS);
  };

  const publishCurrentActivity = async (options?: { forceClear?: boolean }): Promise<void> => {
    if (!deps.discordTransport.isConnected()) {
      return;
    }
    const { base, settings, canPublish } = deps.getPublishContext();
    const activity = canPublish ? buildDiscordActivityInput(base, settings) : null;
    if (activity) {
      try {
        await deps.discordTransport.setActivity?.(activity);
        hasPublishedActivity = true;
      } catch {
        hasPublishedActivity = false;
        if (!deps.discordTransport.isConnected()) {
          connectedClientId = null;
          deps.onConnectivityChanged(false);
          scheduleReconnect();
        }
      }
    } else if (hasPublishedActivity || options?.forceClear) {
      await clearPresence();
    }
  };

  attemptConnect = async (explicitClientId?: string): Promise<void> => {
    const targetClientId = explicitClientId ?? getDesiredClientId();
    if (disposed || !deps.discordTransport.connect) {
      return;
    }

    try {
      await deps.discordTransport.connect(targetClientId);
    } catch {
      // Discord is offline or not running yet; retry on the 15s loop.
    }
    if (disposed) {
      return;
    }
    if (deps.discordTransport.isConnected()) {
      connectedClientId = targetClientId;
      clearReconnectTimer();
      deps.onConnectivityChanged(true);
      await publishCurrentActivity();
      if (!disposed) {
        deps.onStateChanged();
      }
    } else {
      connectedClientId = null;
      deps.onConnectivityChanged(false);
      scheduleReconnect();
    }
  };

  const syncActivity = async (options?: { forceClear?: boolean }): Promise<void> => {
    const desiredClientId = getDesiredClientId();

    if (deps.discordTransport.connect) {
      if (!deps.discordTransport.isConnected()) {
        if (reconnectTimer !== null && pendingReconnectClientId === desiredClientId) {
          return;
        }
        clearReconnectTimer();
        hasPublishedActivity = false;
        connectedClientId = null;
        await attemptConnect(desiredClientId);
        return;
      }
      if (connectedClientId !== desiredClientId) {
        clearReconnectTimer();
        hasPublishedActivity = false;
        await deps.discordTransport.disconnect?.().catch(() => {});
        connectedClientId = null;
        await attemptConnect(desiredClientId);
        return;
      }
    }

    await publishCurrentActivity(options);
  };

  const init = async (persistedClientId: string | null): Promise<void> => {
    customClientId = normalizeDiscordClientId(persistedClientId);
    unsubscribeDisconnect =
      deps.discordTransport.onDisconnected?.(() => {
        if (disposed) {
          return;
        }
        hasPublishedActivity = false;
        connectedClientId = null;
        deps.onConnectivityChanged(false);
        deps.onStateChanged();
        scheduleReconnect();
      }) ?? null;

    const initialClientId = getDesiredClientId();
    if (deps.discordTransport.connect) {
      await deps.discordTransport.connect(initialClientId).catch(() => {});
      if (deps.discordTransport.isConnected()) {
        connectedClientId = initialClientId;
      } else {
        scheduleReconnect();
      }
    }
  };

  const setClientId = async (rawClientId: string | null): Promise<void> => {
    const prevDesired = getDesiredClientId();
    customClientId = normalizeDiscordClientId(rawClientId);
    await deps.settingsStore.update({
      discordClientId: customClientId,
    });

    const nextDesired = getDesiredClientId();
    if (nextDesired === prevDesired && deps.discordTransport.isConnected()) {
      deps.onStateChanged();
      return;
    }

    clearReconnectTimer();
    hasPublishedActivity = false;
    connectedClientId = null;
    await deps.discordTransport.disconnect?.().catch(() => {});
    if (deps.discordTransport.connect) {
      await attemptConnect(nextDesired);
      if (!disposed && !deps.discordTransport.isConnected()) {
        deps.onStateChanged();
      }
      return;
    }
    deps.onConnectivityChanged(deps.discordTransport.isConnected());
    await publishCurrentActivity();
    deps.onStateChanged();
  };

  const dispose = (): void => {
    disposed = true;
    clearReconnectTimer();
    unsubscribeDisconnect?.();
    unsubscribeDisconnect = null;
    connectedClientId = null;
    void deps.discordTransport.disconnect?.().catch(() => {});
  };

  return {
    init,
    isConnected: () => deps.discordTransport.isConnected(),
    hasPublished: () => hasPublishedActivity,
    getClientId: () => customClientId,
    setClientId,
    syncActivity,
    clearPresence,
    resetPublishedFlag: () => {
      hasPublishedActivity = false;
    },
    dispose,
  };
}
