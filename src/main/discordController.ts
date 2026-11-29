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
  getClientIdOverride: () => string | null;
  setClientId: (rawClientId: string | null) => Promise<void>;
  syncActivity: (options?: { forceClear?: boolean }) => Promise<void>;
  clearPresence: () => Promise<void>;
  resetPublishedFlag: () => void;
  dispose: () => void;
}

/**
 * Manages Discord IPC connectivity, 15-second auto-reconnect loop, custom Client ID
 * configuration, and sanitized SET_ACTIVITY publishing.
 */
export function createDiscordController(deps: DiscordControllerDeps): DiscordController {
  let disposed = false;
  let hasPublishedActivity = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribeDisconnect: (() => void) | null = null;
  let clientIdOverride: string | null = null;

  const getEffectiveClientId = (): string => clientIdOverride ?? DEFAULT_DISCORD_CLIENT_ID;

  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const clearPresence = async (): Promise<void> => {
    hasPublishedActivity = false;
    if (deps.discordTransport.isConnected()) {
      await deps.discordTransport.clearActivity().catch(() => {});
    }
  };

  let attemptConnect!: () => Promise<void>;

  const scheduleReconnect = (): void => {
    if (
      disposed ||
      !deps.discordTransport.connect ||
      deps.discordTransport.isConnected() ||
      reconnectTimer !== null
    ) {
      return;
    }
    reconnectTimer = scheduleUnrefTimeout(() => {
      reconnectTimer = null;
      if (!disposed) {
        void attemptConnect();
      }
    }, DISCORD_RECONNECT_INTERVAL_MS);
  };

  const syncActivity = async (options?: { forceClear?: boolean }): Promise<void> => {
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
          deps.onConnectivityChanged(false);
          scheduleReconnect();
        }
      }
    } else if (hasPublishedActivity || options?.forceClear) {
      await clearPresence();
    }
  };

  attemptConnect = async (): Promise<void> => {
    if (disposed || !deps.discordTransport.connect) {
      return;
    }
    try {
      await deps.discordTransport.connect(getEffectiveClientId());
    } catch {
      // Discord is offline or not running yet; retry on the 15s loop.
    }
    if (disposed) {
      return;
    }
    if (deps.discordTransport.isConnected()) {
      clearReconnectTimer();
      deps.onConnectivityChanged(true);
      await syncActivity();
      if (!disposed) {
        deps.onStateChanged();
      }
    } else {
      deps.onConnectivityChanged(false);
      scheduleReconnect();
    }
  };

  const init = async (persistedClientId: string | null): Promise<void> => {
    clientIdOverride = persistedClientId;
    unsubscribeDisconnect =
      deps.discordTransport.onDisconnected?.(() => {
        if (disposed) {
          return;
        }
        hasPublishedActivity = false;
        deps.onConnectivityChanged(false);
        deps.onStateChanged();
        scheduleReconnect();
      }) ?? null;

    if (deps.discordTransport.connect) {
      await deps.discordTransport.connect(getEffectiveClientId()).catch(() => {});
      if (!deps.discordTransport.isConnected()) {
        scheduleReconnect();
      }
    }
  };

  const setClientId = async (rawClientId: string | null): Promise<void> => {
    const nextOverride = normalizeDiscordClientId(rawClientId);
    const prevEffective = getEffectiveClientId();
    clientIdOverride = nextOverride;
    await deps.settingsStore.update({ discordClientId: nextOverride });

    if (getEffectiveClientId() === prevEffective) {
      deps.onStateChanged();
      return;
    }

    clearReconnectTimer();
    hasPublishedActivity = false;
    await deps.discordTransport.disconnect?.().catch(() => {});
    if (deps.discordTransport.connect) {
      await attemptConnect();
      if (!disposed && !deps.discordTransport.isConnected()) {
        deps.onStateChanged();
      }
      return;
    }
    deps.onConnectivityChanged(deps.discordTransport.isConnected());
    await syncActivity();
    deps.onStateChanged();
  };

  const dispose = (): void => {
    disposed = true;
    clearReconnectTimer();
    unsubscribeDisconnect?.();
    unsubscribeDisconnect = null;
    void deps.discordTransport.disconnect?.().catch(() => {});
  };

  return {
    init,
    isConnected: () => deps.discordTransport.isConnected(),
    hasPublished: () => hasPublishedActivity,
    getClientIdOverride: () => clientIdOverride,
    setClientId,
    syncActivity,
    clearPresence,
    resetPublishedFlag: () => {
      hasPublishedActivity = false;
    },
    dispose,
  };
}
