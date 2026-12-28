import {
  channelKey,
  CloseCode,
  PROTOCOL_VERSION,
  type ChannelKey,
  type ChannelName,
  type ErrorMessage,
  type Season,
  type ServerMessage,
  type SubscribeMessage,
  type UnsubscribeMessage,
} from '@tickforge/protocol';
import { WebSocket, type RawData } from 'ws';
import type { MarketFeed, Subscriber } from './feed.ts';
import { channelNameOf, parseClientMessage } from './messages.ts';

/** A client may send this many messages at once and this many per second. */
const MESSAGE_BURST = 30;
const MESSAGES_PER_SECOND = 10;

/** Time for a client to read the close code before the socket is destroyed. */
const CLOSE_TIMEOUT_MS = 5_000;

export interface ConnectionOptions {
  readonly heartbeatMs: number;
  readonly maxSubscriptions: number;
  readonly maxBufferBytes: number;
}

/** What a connection needs to know beyond the channels. */
export interface MarketAccess {
  readonly findAccountId: (token: string) => number | null;
  readonly season: () => Season;
}

interface Subscription {
  readonly name: ChannelName;
  readonly isViewer: boolean;
}

/** One WebSocket client: its login, subscriptions and outgoing buffer. */
export class Connection implements Subscriber {
  readonly #socket: WebSocket;
  readonly #feed: MarketFeed;
  readonly #options: ConnectionOptions;
  readonly #market: MarketAccess;
  readonly #subscriptions = new Map<ChannelKey, Subscription>();
  #accountId: number | null = null;
  #receivedAny = false;
  #allowance = MESSAGE_BURST;
  #allowanceUpdated = performance.now();
  #isAlive = true;
  #isClosing = false;

  constructor(
    socket: WebSocket,
    feed: MarketFeed,
    options: ConnectionOptions,
    market: MarketAccess,
  ) {
    this.#socket = socket;
    this.#feed = feed;
    this.#options = options;
    this.#market = market;

    socket.on('message', (data, isBinary) => {
      this.#isAlive = true;
      if (!this.#isClosing) {
        this.#receive(data, isBinary);
      }
    });
    socket.on('pong', () => {
      this.#isAlive = true;
    });
    // For example a message above the size limit. The close event follows.
    socket.on('error', () => undefined);
    socket.on('close', () => {
      this.#detach();
    });
    this.#sendMessage({
      type: 'hello',
      version: PROTOCOL_VERSION,
      heartbeatMs: options.heartbeatMs,
      time: Date.now(),
      season: market.season(),
    });
  }

  /**
   * The message goes into this client's own buffer, so the caller never waits.
   * A client whose buffer is over the limit is disconnected instead.
   */
  send(message: string): void {
    if (this.#isClosing || this.#socket.readyState !== WebSocket.OPEN) {
      return;
    }
    if (this.#socket.bufferedAmount > this.#options.maxBufferBytes) {
      this.close(CloseCode.SLOW_CONSUMER, 'Client reads too slowly');
      return;
    }
    this.#socket.send(message);
  }

  sendWaking(isWaking: boolean): void {
    this.#sendMessage({ type: 'waking', isWaking });
  }

  /** Called once per heartbeat interval. */
  heartbeat(): void {
    if (this.#isClosing) {
      return;
    }
    if (!this.#isAlive) {
      this.#socket.terminate();
      return;
    }
    this.#isAlive = false;
    this.#socket.ping();
    const sequences: Partial<Record<ChannelKey, number>> = {};
    for (const [key, { name }] of this.#subscriptions) {
      sequences[key] = this.#feed.sequenceOf(name, this.#accountId);
    }
    this.#sendMessage({ type: 'heartbeat', sequences });
  }

  close(code: number, reason: string): void {
    if (this.#isClosing) {
      return;
    }
    this.#isClosing = true;
    this.#detach();
    this.#socket.close(code, reason);
    const timeout = setTimeout(() => {
      this.#socket.terminate();
    }, CLOSE_TIMEOUT_MS);
    this.#socket.once('close', () => {
      clearTimeout(timeout);
    });
  }

  terminate(): void {
    this.#socket.terminate();
  }

  #receive(data: RawData, isBinary: boolean): void {
    if (!this.#takeAllowance()) {
      this.#refuse('RATE_LIMITED', 'Too many messages');
      this.close(CloseCode.RATE_LIMITED, 'Too many messages');
      return;
    }
    const isFirst = !this.#receivedAny;
    this.#receivedAny = true;
    const message = isBinary || !Buffer.isBuffer(data) ? null : parseClientMessage(data.toString());
    if (message === null) {
      this.#rejectMessage('Message is not valid');
      return;
    }
    switch (message.type) {
      case 'auth':
        if (isFirst) {
          this.#authenticate(message.token);
        } else {
          this.#rejectMessage('Authentication must be the first message');
        }
        break;
      case 'subscribe':
        this.#subscribe(message);
        break;
      case 'unsubscribe':
        this.#unsubscribe(message);
        break;
    }
  }

  #authenticate(token: string): void {
    const accountId = this.#market.findAccountId(token);
    if (accountId === null) {
      this.#refuse('UNAUTHORIZED', 'Unknown API token');
      this.close(CloseCode.UNAUTHORIZED, 'Unknown API token');
      return;
    }
    this.#accountId = accountId;
    this.#sendMessage({ type: 'authenticated', accountId });
  }

  #subscribe(message: SubscribeMessage): void {
    const name = channelNameOf(message);
    if (name.channel === 'account' && this.#accountId === null) {
      this.#refuse('UNAUTHORIZED', 'The account channel needs authentication');
      return;
    }
    const key = channelKey(name);
    if (
      !this.#subscriptions.has(key) &&
      this.#subscriptions.size >= this.#options.maxSubscriptions
    ) {
      this.#refuse('SUBSCRIPTION_LIMIT', 'Too many subscriptions on this connection');
      return;
    }
    const isMarketData = name.channel !== 'viewers' && name.channel !== 'account';
    this.#subscriptions.set(key, { name, isViewer: isMarketData && message.viewer !== false });
    this.#feed.subscribe(this, name, this.#accountId);
    this.#updateViewer();
  }

  #unsubscribe(message: UnsubscribeMessage): void {
    const name = channelNameOf(message);
    if (!this.#subscriptions.delete(channelKey(name))) {
      this.#refuse('NOT_SUBSCRIBED', 'There is no such subscription');
      return;
    }
    this.#feed.unsubscribe(this, name, this.#accountId);
    this.#updateViewer();
    this.#sendMessage({ type: 'unsubscribed', ...name });
  }

  #updateViewer(): void {
    const isViewer = [...this.#subscriptions.values()].some((entry) => entry.isViewer);
    this.#feed.setViewer(this, isViewer);
  }

  #detach(): void {
    for (const { name } of this.#subscriptions.values()) {
      this.#feed.unsubscribe(this, name, this.#accountId);
    }
    this.#subscriptions.clear();
    this.#feed.setViewer(this, false);
  }

  #takeAllowance(): boolean {
    const now = performance.now();
    const earned = ((now - this.#allowanceUpdated) / 1_000) * MESSAGES_PER_SECOND;
    this.#allowance = Math.min(MESSAGE_BURST, this.#allowance + earned);
    this.#allowanceUpdated = now;
    if (this.#allowance < 1) {
      return false;
    }
    this.#allowance -= 1;
    return true;
  }

  #rejectMessage(reason: string): void {
    this.#refuse('INVALID_MESSAGE', reason);
    this.close(CloseCode.INVALID_MESSAGE, reason);
  }

  #refuse(code: ErrorMessage['code'], message: string): void {
    this.#sendMessage({ type: 'error', code, message });
  }

  #sendMessage(message: ServerMessage): void {
    this.send(JSON.stringify(message));
  }
}
