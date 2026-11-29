export interface DiscordActivityInput {
  details: string;
  state?: string;
  largeImageKey: string;
  largeImageText: string;
  smallImageKey?: string;
  smallImageText?: string;
  startTimestampSec?: number;
}

/**
 * Thin Discord IPC boundary interface injected into Main runtime.
 * Ticket 02 uses `isConnected` and `clearActivity` on Sign Out / Auth invalidation;
 * Ticket 03/04 extends activity publishing and reconnect orchestration against this seam.
 */
export interface DiscordTransport {
  isConnected: () => boolean;
  setActivity?: (activity: DiscordActivityInput) => Promise<void>;
  clearActivity: () => Promise<void>;
}

/** Creates a default no-op Discord transport when no live IPC client is attached. */
export function createNoopDiscordTransport(): DiscordTransport {
  return {
    isConnected: () => false,
    setActivity: async () => {},
    clearActivity: async () => {},
  };
}
