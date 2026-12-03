import type { ActivityToggleSettings, ConsolePlatform } from '../shared/types';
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

export interface DiscordClientIdConfig {
  switchClientId: string | null;
  switch2ClientId: string | null;
}

export interface DiscordControllerDeps {
  discordTransport: DiscordTransport;
  settingsStore: SettingsStore;
  getPublishContext: () => DiscordPublishContext;
  onConnectivityChanged: (connected: boolean) => void;
  onStateChanged: () => void;
}

export interface DiscordController {
  init: (persisted: DiscordClientIdConfig) => Promise<void>;
  isConnected: () => boolean;
  hasPublished: () => boolean;
  getClientIds: () => DiscordClientIdConfig;
  setSwitchClientId: (rawClientId: string | null) => Promise<void>;
  setSwitch2ClientId: (rawClientId: string | null) => Promise<void>;
  syncActivity: (options?: { forceClear?: boolean }) => Promise<void>;
  clearPresence: () => Promise<void>;
  resetPublishedFlag: () => void;
  dispose: () => void;
}

/**
 * Manages Discord IPC connectivity, hardware-specific Client ID switching (Nintendo Switch vs
 * Nintendo Switch 2 with cross-fallback), 15-second auto-reconnect loop, and sanitized
 * SET_ACTIVITY publishing.
 */
export function createDiscordController(deps: DiscordControllerDeps): DiscordController {
  let disposed = false;
  let hasPublishedActivity = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribeDisconnect: (() => void) | null = null;
  let switchClientId: string | null = null;
  let switch2ClientId: string | null = null;
  let connectedClientId: string | null = null;
  let pendingReconnectClientId: string | null = null;

  const resolveClientIdForPlatform = (platform: ConsolePlatform | null): string | null => {
    if (platform === 'Switch 2') {
      return switch2ClientId ?? switchClientId;
    }
    return switchClientId ?? switch2ClientId;
  };

  const getDesiredClientId = (): string | null => {
    const context = deps.getPublishContext();
    return resolveClientIdForPlatform(context.base.platform);
  };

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

  let attemptConnect!: (explicitClientId?: string | null) => Promise<void>;

  const scheduleReconnect = (): void => {
    clearReconnectTimer();
    const desired = getDesiredClientId();
    if (
      disposed ||
      !desired ||
      !deps.discordTransport.connect ||
      deps.discordTransport.isConnected()
    ) {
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

  attemptConnect = async (explicitClientId?: string | null): Promise<void> => {
    const targetClientId = explicitClientId !== undefined ? explicitClientId : getDesiredClientId();
    if (disposed || !deps.discordTransport.connect) {
      return;
    }
    if (!targetClientId) {
      clearReconnectTimer();
      connectedClientId = null;
      hasPublishedActivity = false;
      await deps.discordTransport.disconnect?.().catch(() => {});
      deps.onConnectivityChanged(false);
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
      if (!desiredClientId) {
        if (deps.discordTransport.isConnected() || connectedClientId !== null) {
          clearReconnectTimer();
          hasPublishedActivity = false;
          connectedClientId = null;
          await deps.discordTransport.disconnect?.().catch(() => {});
          deps.onConnectivityChanged(false);
        }
        return;
      }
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

  const init = async (persisted: DiscordClientIdConfig): Promise<void> => {
    switchClientId = normalizeDiscordClientId(persisted.switchClientId);
    switch2ClientId = normalizeDiscordClientId(persisted.switch2ClientId);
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

    const initialClientId = resolveClientIdForPlatform(null);
    if (deps.discordTransport.connect && initialClientId) {
      await deps.discordTransport.connect(initialClientId).catch(() => {});
      if (deps.discordTransport.isConnected()) {
        connectedClientId = initialClientId;
      } else {
        scheduleReconnect();
      }
    }
  };

  const applyClientIdUpdate = async (
    nextSwitchId: string | null,
    nextSwitch2Id: string | null,
  ): Promise<void> => {
    const prevDesired = getDesiredClientId();
    switchClientId = nextSwitchId;
    switch2ClientId = nextSwitch2Id;
    await deps.settingsStore.update({
      discordSwitchClientId: switchClientId,
      discordSwitch2ClientId: switch2ClientId,
    });

    const nextDesired = getDesiredClientId();
    if (nextDesired === prevDesired && (deps.discordTransport.isConnected() || !nextDesired)) {
      deps.onStateChanged();
      return;
    }

    clearReconnectTimer();
    hasPublishedActivity = false;
    connectedClientId = null;
    await deps.discordTransport.disconnect?.().catch(() => {});
    if (deps.discordTransport.connect) {
      if (nextDesired) {
        await attemptConnect(nextDesired);
        if (!disposed && !deps.discordTransport.isConnected()) {
          deps.onStateChanged();
        }
      } else {
        deps.onConnectivityChanged(false);
        deps.onStateChanged();
      }
      return;
    }
    deps.onConnectivityChanged(deps.discordTransport.isConnected());
    await publishCurrentActivity();
    deps.onStateChanged();
  };

  const setSwitchClientId = async (rawClientId: string | null): Promise<void> => {
    await applyClientIdUpdate(normalizeDiscordClientId(rawClientId), switch2ClientId);
  };

  const setSwitch2ClientId = async (rawClientId: string | null): Promise<void> => {
    await applyClientIdUpdate(switchClientId, normalizeDiscordClientId(rawClientId));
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
    getClientIds: () => ({ switchClientId, switch2ClientId }),
    setSwitchClientId,
    setSwitch2ClientId,
    syncActivity,
    clearPresence,
    resetPublishedFlag: () => {
      hasPublishedActivity = false;
    },
    dispose,
  };
}
