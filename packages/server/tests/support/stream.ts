import type {
  ChannelName,
  ClientMessage,
  HeartbeatMessage,
  ServerMessage,
  SnapshotMessage,
  UpdateMessage,
} from '@tickforge/protocol';
import { expect, onTestFinished } from 'vitest';
import { WebSocket, type ClientOptions } from 'ws';
import { waitUntil } from './client.ts';

type ChannelMessage = SnapshotMessage | UpdateMessage;

/** A bare WebSocket client that records everything it receives. */
export class StreamProbe {
  readonly socket: WebSocket;
  readonly messages: ServerMessage[] = [];
  closed: { readonly code: number; readonly reason: string } | null = null;

  private constructor(url: string, options: ClientOptions) {
    this.socket = new WebSocket(`${url.replace('http', 'ws')}/v1/stream`, options);
    this.socket.on('message', (data: Buffer) => {
      this.messages.push(JSON.parse(data.toString()) as ServerMessage);
    });
    this.socket.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString() };
    });
    this.socket.on('error', () => undefined);
    onTestFinished(() => {
      this.socket.terminate();
    });
  }

  static async open(url: string, options: ClientOptions = {}): Promise<StreamProbe> {
    const probe = new StreamProbe(url, options);
    await probe.waitFor('hello');
    return probe;
  }

  send(message: ClientMessage): void {
    this.socket.send(JSON.stringify(message));
  }

  /** Subscribes and waits for the snapshot. */
  async subscribe(name: ChannelName, viewer?: boolean) {
    const before = this.of(name.channel).length;
    this.send({ type: 'subscribe', ...name, ...(viewer !== undefined && { viewer }) });
    await waitUntil('the snapshot arrives', () => this.of(name.channel).length > before);
    return this;
  }

  async authenticate(token: string): Promise<this> {
    this.send({ type: 'auth', token });
    await this.waitFor('authenticated');
    return this;
  }

  /** Snapshots and updates of one channel in the order of arrival. */
  of<Name extends ChannelMessage['channel']>(
    channel: Name,
  ): Extract<ChannelMessage, { channel: Name }>[] {
    return this.messages.filter(
      (message): message is Extract<ChannelMessage, { channel: Name }> =>
        'channel' in message && message.type !== 'unsubscribed' && message.channel === channel,
    );
  }

  async waitFor(type: ServerMessage['type']): Promise<ServerMessage> {
    await waitUntil(`a message of type ${type} arrives`, () =>
      this.messages.some((message) => message.type === type),
    );
    return this.messages.find((message) => message.type === type) ?? expect.fail();
  }

  async waitForClose(): Promise<number> {
    await waitUntil('the connection is closed', () => this.closed !== null);
    return this.closed?.code ?? 0;
  }

  /** Waits for a heartbeat sent from now on, which follows all earlier messages. */
  async nextHeartbeat(): Promise<HeartbeatMessage> {
    const seen = this.messages.length;
    const find = () =>
      this.messages
        .slice(seen)
        .find((message): message is HeartbeatMessage => message.type === 'heartbeat');
    await waitUntil('a heartbeat arrives', () => find() !== undefined);
    return find() ?? expect.fail();
  }
}

/** Fails unless a snapshot comes first and each update continues the last one. */
export function expectContinuous(messages: readonly ChannelMessage[]): void {
  let sequence = -1;
  for (const message of messages) {
    if (message.type === 'update') {
      expect(message.previous).toBe(sequence);
      expect(message.sequence).toBeGreaterThan(sequence);
    }
    sequence = message.sequence;
  }
}

/** Applies book messages in the simplest possible way. */
export function rebuildBook(messages: readonly Extract<ChannelMessage, { channel: 'book' }>[]) {
  const sides = { bids: new Map<number, object>(), asks: new Map<number, object>() };
  for (const message of messages) {
    for (const side of ['bids', 'asks'] as const) {
      if (message.type === 'snapshot') {
        sides[side].clear();
      }
      for (const level of message[side]) {
        if (level.quantity === 0) {
          expect(sides[side].delete(level.price)).toBe(true);
        } else {
          sides[side].set(level.price, level);
        }
      }
    }
  }
  const sorted = (side: Map<number, object>, direction: 1 | -1) =>
    [...side].sort(([a], [b]) => direction * (a - b)).map(([, level]) => level);
  return { bids: sorted(sides.bids, -1), asks: sorted(sides.asks, 1) };
}
