import { Client, type ClientOptions, type SetActivity } from '@xhayper/discord-rpc';
import { ActivityType, StatusDisplayType } from 'discord-api-types/v10';
import { DEFAULT_DISCORD_CLIENT_ID } from '../shared/constants';

export interface DiscordActivityInput {
  details: string;
  state?: string;
  largeImageKey: string;
  largeImageText: string;
  smallImageKey?: string;
  smallImageText?: string;
  startTimestampSec?: number;
}

/** Thin Discord IPC boundary interface injected into Main runtime. */
export interface DiscordTransport {
  isConnected: () => boolean;
  connect?: (clientId: string) => Promise<void>;
  disconnect?: () => Promise<void>;
  setActivity?: (activity: DiscordActivityInput) => Promise<void>;
  clearActivity: () => Promise<void>;
  onDisconnected?: (listener: () => void) => () => void;
}

export interface DiscordRpcTransportOptions {
  transport?: ClientOptions['transport'];
}

export function toSetActivityPayload(activity: DiscordActivityInput): SetActivity {
  const payload: SetActivity = {
    type: ActivityType.Playing,
    statusDisplayType: StatusDisplayType.Details,
    details: activity.details,
    largeImageKey: activity.largeImageKey,
    largeImageText: activity.largeImageText,
  };
  if (activity.state) {
    payload.state = activity.state;
  }
  if (activity.smallImageKey) {
    payload.smallImageKey = activity.smallImageKey;
  }
  if (activity.smallImageText) {
    payload.smallImageText = activity.smallImageText;
  }
  if (activity.startTimestampSec !== undefined) {
    payload.startTimestamp = activity.startTimestampSec;
  }
  return payload;
}

/** Formats a DiscordActivityInput into the exact sanitized Discord SET_ACTIVITY `activity` IPC JSON. */
export function toDiscordIpcActivityJson(activity: DiscordActivityInput): Record<string, unknown> {
  const mapped = toSetActivityPayload(activity);
  const assets: Record<string, string> = {};
  if (mapped.largeImageKey) {
    assets.large_image = mapped.largeImageKey;
  }
  if (mapped.largeImageText) {
    assets.large_text = mapped.largeImageText;
  }
  if (mapped.smallImageKey) {
    assets.small_image = mapped.smallImageKey;
  }
  if (mapped.smallImageText) {
    assets.small_text = mapped.smallImageText;
  }

  const json: Record<string, unknown> = {
    type: mapped.type,
    status_display_type: mapped.statusDisplayType,
    details: mapped.details,
  };
  if (mapped.state) {
    json.state = mapped.state;
  }
  if (mapped.startTimestamp !== undefined) {
    json.timestamps = { start: mapped.startTimestamp };
  }
  json.assets = assets;
  return json;
}

/** Creates a live Discord local IPC transport backed by `@xhayper/discord-rpc`. */
export function createDiscordRpcTransport(options: DiscordRpcTransportOptions = {}): DiscordTransport {
  let currentClient: Client | null = null;
  let activeClientId: string = DEFAULT_DISCORD_CLIENT_ID;
  let connected = false;
  let markIntentionalClose: (() => void) | null = null;
  let connectInFlight: Promise<void> | null = null;
  const disconnectListeners = new Set<() => void>();

  const disconnect = async (): Promise<void> => {
    connected = false;
    markIntentionalClose?.();
    markIntentionalClose = null;
    const clientToClose = currentClient;
    currentClient = null;
    if (clientToClose) {
      await clientToClose.destroy().catch(() => {});
    }
  };

  const connect = async (clientId: string = DEFAULT_DISCORD_CLIENT_ID): Promise<void> => {
    const resolvedClientId = clientId.trim() || DEFAULT_DISCORD_CLIENT_ID;
    if (connected && currentClient?.isConnected && activeClientId === resolvedClientId) {
      return;
    }

    if (connectInFlight) {
      await connectInFlight.catch(() => {});
      if (connected && currentClient?.isConnected && activeClientId === resolvedClientId) {
        return;
      }
    }

    const attempt = (async () => {
      await disconnect();
      activeClientId = resolvedClientId;

      const client = new Client({
        clientId: resolvedClientId,
        ...(options.transport ? { transport: options.transport } : {}),
      });

      let intentionalClose = false;
      markIntentionalClose = () => {
        intentionalClose = true;
      };

      client.on('disconnected', () => {
        const wasConnected = connected;
        if (currentClient === client) {
          connected = false;
          currentClient = null;
          markIntentionalClose = null;
        }
        if (!intentionalClose && wasConnected) {
          for (const listener of [...disconnectListeners]) {
            listener();
          }
        }
      });

      currentClient = client;
      try {
        await client.connect();
        if (intentionalClose || currentClient !== client) {
          await client.destroy().catch(() => {});
          return;
        }
        connected = client.isConnected;
      } catch (error) {
        intentionalClose = true;
        if (currentClient === client) {
          connected = false;
          currentClient = null;
          markIntentionalClose = null;
        }
        await client.destroy().catch(() => {});
        throw error;
      }
    })();

    connectInFlight = attempt;
    try {
      await attempt;
    } finally {
      if (connectInFlight === attempt) {
        connectInFlight = null;
      }
    }
  };

  return {
    isConnected: () => connected && Boolean(currentClient?.isConnected),
    connect,
    disconnect,
    setActivity: async (activity: DiscordActivityInput): Promise<void> => {
      if (!connected || !currentClient?.isConnected || !currentClient.user) {
        throw new Error('Discord IPC is not connected.');
      }
      await currentClient.user.setActivity(toSetActivityPayload(activity));
    },
    clearActivity: async (): Promise<void> => {
      if (!connected || !currentClient?.isConnected || !currentClient.user) {
        return;
      }
      await currentClient.user.clearActivity();
    },
    onDisconnected: (listener: () => void) => {
      disconnectListeners.add(listener);
      return () => {
        disconnectListeners.delete(listener);
      };
    },
  };
}

/** Creates a default no-op Discord transport when no live IPC client is attached. */
export function createNoopDiscordTransport(): DiscordTransport {
  return {
    isConnected: () => false,
    setActivity: async () => {},
    clearActivity: async () => {},
  };
}
