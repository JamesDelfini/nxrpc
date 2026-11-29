import { Transport, type ClientOptions, type TransportOptions } from '@xhayper/discord-rpc';
import { ActivityType, StatusDisplayType } from 'discord-api-types/v10';
import { describe, expect, it } from 'vitest';
import { createDiscordRpcTransport, toDiscordIpcActivityJson } from '../../src/main/discordTransport';
import { DEFAULT_DISCORD_CLIENT_ID } from '../../src/shared/constants';

interface SentFrame {
  cmd: string;
  nonce: string | null;
  args: Record<string, unknown>;
}

function createFakeDiscordTransportHarness() {
  const instances: FakeDiscordTransport[] = [];
  let shouldRejectConnect = false;

  class FakeDiscordTransport extends Transport {
    private open = false;
    readonly sentFrames: SentFrame[] = [];
    readonly clientIdAtCreate: string;

    constructor(options: TransportOptions) {
      super(options);
      this.clientIdAtCreate = options.client.clientId;
      instances.push(this);
    }

    get isOpen(): boolean {
      return this.open;
    }

    async connect(): Promise<void> {
      if (shouldRejectConnect) {
        throw new Error('Could not find any Discord client');
      }
      this.open = true;
      this.isConnected = true;
      this.emit('open');
      this.emit('message', {
        cmd: 'DISPATCH',
        evt: 'READY',
        nonce: null,
        data: {
          v: 1,
          config: {
            cdn_host: 'cdn.discordapp.com',
            api_endpoint: '//discord.com/api',
            environment: 'production',
          },
          user: {
            id: '100000000000000001',
            username: 'nxrpc-tester',
            discriminator: '0',
          },
        },
      });
    }

    send(data?: unknown): void {
      if (data && typeof data === 'object' && 'cmd' in data) {
        const frame = data as SentFrame;
        this.sentFrames.push(frame);
        if (frame.nonce) {
          queueMicrotask(() => {
            this.emit('message', {
              cmd: frame.cmd as SentFrame['cmd'],
              nonce: frame.nonce,
              data: {},
            } as never);
          });
        }
      }
    }

    ping(): void {}

    async close(): Promise<void> {
      if (!this.open) return;
      this.open = false;
      this.isConnected = false;
      this.emit('close', 'Closed by client');
    }

    simulateDiscordCrash(): void {
      this.open = false;
      this.isConnected = false;
      this.emit('close', 'Closed by Discord');
    }
  }

  return {
    transportOption: { type: FakeDiscordTransport } satisfies ClientOptions['transport'],
    instances,
    setShouldRejectConnect: (next: boolean) => {
      shouldRejectConnect = next;
    },
  };
}

describe('createDiscordRpcTransport (@xhayper/discord-rpc boundary)', () => {
  it('connects with bundled default or custom Client ID, maps SET_ACTIVITY wire frames, clears activity, and handles reconnect/disconnect events', async () => {
    const harness = createFakeDiscordTransportHarness();
    const rpc = createDiscordRpcTransport({ transport: harness.transportOption });

    expect(rpc.isConnected()).toBe(false);

    let disconnectEvents = 0;
    const unsubscribe = rpc.onDisconnected?.(() => {
      disconnectEvents += 1;
    });

    // Initial connect fails when Discord is closed, then succeeds on retry (no stale rejected promise)
    harness.setShouldRejectConnect(true);
    await expect(rpc.connect!(DEFAULT_DISCORD_CLIENT_ID)).rejects.toThrow(/Discord/i);
    expect(rpc.isConnected()).toBe(false);
    expect(disconnectEvents).toBe(0);

    harness.setShouldRejectConnect(false);
    await rpc.connect!(DEFAULT_DISCORD_CLIENT_ID);
    expect(rpc.isConnected()).toBe(true);
    expect(harness.instances.at(-1)?.clientIdAtCreate).toBe(DEFAULT_DISCORD_CLIENT_ID);

    // Publishes SET_ACTIVITY with Playing type, StatusDisplayType.Details, assets, and timestamps.start
    const activityInput = {
      details: 'Mario Kart World',
      state: 'Online Knockout Tour · 24 Players',
      largeImageKey: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
      largeImageText: 'Mario Kart World',
      smallImageKey: 'badge_switch_2',
      smallImageText: 'Nintendo Switch 2',
      startTimestampSec: 1_700_000_000,
    };
    await rpc.setActivity!(activityInput);

    const activeTransport = harness.instances.at(-1)!;
    expect(activeTransport.sentFrames).toHaveLength(1);
    const setFrame = activeTransport.sentFrames[0]!;
    expect(setFrame.cmd).toBe('SET_ACTIVITY');
    expect(setFrame.args.activity).toEqual(
      expect.objectContaining(toDiscordIpcActivityJson(activityInput)),
    );
    expect(setFrame.args.activity).toEqual(
      expect.objectContaining({
        type: ActivityType.Playing,
        status_display_type: StatusDisplayType.Details,
        details: 'Mario Kart World',
        state: 'Online Knockout Tour · 24 Players',
        assets: {
          large_image: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
          large_text: 'Mario Kart World',
          small_image: 'badge_switch_2',
          small_text: 'Nintendo Switch 2',
        },
        timestamps: {
          start: 1_700_000_000,
        },
      }),
    );

    // clearActivity sends SET_ACTIVITY without activity payload
    await rpc.clearActivity();
    expect(activeTransport.sentFrames).toHaveLength(2);
    expect(activeTransport.sentFrames[1]!.cmd).toBe('SET_ACTIVITY');
    expect(activeTransport.sentFrames[1]!.args.activity).toBeUndefined();

    // Unexpected Discord close notifies onDisconnected listeners and updates isConnected()
    activeTransport.simulateDiscordCrash();
    expect(rpc.isConnected()).toBe(false);
    expect(disconnectEvents).toBe(1);

    // Reconnecting with a custom Client ID works cleanly and intentional disconnect does NOT emit onDisconnected
    await rpc.connect!('999888777666555444');
    expect(rpc.isConnected()).toBe(true);
    expect(harness.instances.at(-1)?.clientIdAtCreate).toBe('999888777666555444');

    await rpc.disconnect!();
    expect(rpc.isConnected()).toBe(false);
    expect(disconnectEvents).toBe(1);

    unsubscribe?.();
  });
});
