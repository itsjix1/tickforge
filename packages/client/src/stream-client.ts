import {
  channelKey,
  CloseCode,
  PROTOCOL_VERSION,
  SNAPSHOT_FILLS,
  STREAM_PATH,
  type Account,
  type AccountFill,
  type AccountSnapshot,
  type AccountUpdate,
  type Candle,
  type CandleInterval,
  type ChannelKey,
  type ChannelName,
  type ClientMessage,
  type HeartbeatMessage,
  type HelloMessage,
  type OpenOrder,
  type OrderUpdate,
  type Season,
  type ServerMessage,
  type SnapshotMessage,
  type Trade,
  type TradesSnapshot,
  type UpdateMessage,
} from '@tickforge/protocol';
import { reconnectDelay } from './backoff.ts';
import { retryAfterOf } from './http-client.ts';
import { OrderBook } from './order-book.ts';

/** Time to connect and to receive the first message. */
const CONNECT_TIMEOUT_MS = 10_000;
/** Heartbeat intervals without any message after which a connection is dead. */
const MISSED_HEARTBEATS = 2.5;
/** Without a message for this many heartbeat intervals, the device has probably slept. */
const QUIET_HEARTBEATS = 1.5;
/** An attempt to connect that is older than this was probably interrupted. */
const QUIET_CONNECTING_MS = 3_000;
/** A connection that lasted this long resets the backoff. */
const STABLE_AFTER_MS = 5_000;

/**
 * `limited` is like `disconnected`, but the server refused the connection because
 * there are too many from this address. `waking` means that there is a server, or a
 * proxy in front of it, but the market is not ready yet.
 *
 * `unauthorized` and `unsupported` are final, like `closed`: the token is
 * unknown, or the server speaks another version of the protocol.
 */
export type StreamStatus =
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'limited'
  | 'waking'
  | 'unauthorized'
  | 'unsupported'
  | 'closed';

export interface AccountState {
  readonly account: Account;
  readonly openOrders: ReadonlyMap<number, OpenOrder>;
  /** False if the account had more open orders than a snapshot can hold. */
  readonly hasAllOrders: boolean;
}

export interface StreamHandlers {
  onStatus?(status: StreamStatus): void;
  /**
   * The season, with every connection. `time` is the server's clock. If `isNew`,
   * another season was seen before: the first events that follow have `isInitial`
   * set, and nothing from earlier counts any more.
   */
  onSeason?(event: {
    readonly season: Season;
    readonly time: number;
    readonly isNew: boolean;
  }): void;
  /** The book changed or was synchronized again. */
  onBook?(book: OrderBook): void;
  /**
   * New trades, oldest first, each exactly once. `missed` counts trades that
   * happened while disconnected and are too old for the snapshot. The first
   * call has `isInitial` set and contains trades from before the subscription.
   */
  onTrades?(event: {
    readonly trades: readonly Trade[];
    readonly missed: number;
    readonly isInitial: boolean;
    /** Current price for valuations. */
    readonly referencePrice: number | null;
  }): void;
  /** Each candle replaces the one with its open time, or all if `isSnapshot`. */
  onCandles?(event: {
    readonly interval: CandleInterval;
    readonly candles: readonly Candle[];
    readonly isSnapshot: boolean;
  }): void;
  onViewers?(viewers: number): void;
  /**
   * Fills arrive exactly once. `mayHaveMissedFills` means that more fills
   * happened while disconnected than a snapshot can hold.
   */
  onAccount?(
    state: AccountState,
    changes: {
      readonly orders: readonly OrderUpdate[];
      readonly fills: readonly AccountFill[];
      readonly mayHaveMissedFills: boolean;
      readonly isInitial: boolean;
    },
  ): void;
  /** Commands wait for the server's database to wake up, or no longer. */
  onWaking?(isWaking: boolean): void;
  /** A message was missed and a new snapshot was requested. */
  onGap?(channel: ChannelKey): void;
  /** The server refused a request, for example because of a limit. */
  onError?(code: string, message: string): void;
}

export interface StreamClientOptions {
  /** URL of the HTTP API, for example `http://127.0.0.1:3000`. */
  readonly baseUrl: string;
  readonly channels: readonly ChannelName[];
  readonly handlers: StreamHandlers;
  /** Needed for the account channel. */
  readonly token?: string;
  /** False for programs, so that they do not count as viewers. */
  readonly viewer?: boolean;
  readonly minBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly random?: () => number;
  readonly webSocket?: typeof globalThis.WebSocket;
  readonly fetch?: typeof globalThis.fetch;
}

interface Subscription {
  readonly name: ChannelName;
  /** What the server was last told on this connection. */
  isViewer: boolean;
  /** Sequence of the local state, or `null` while waiting for a snapshot. */
  sequence: number | null;
  /** Heartbeats received while waiting. The snapshot itself can be missed. */
  heartbeatsWaited: number;
}

/**
 * Keeps local copies of the subscribed channels. A gap in the sequence numbers
 * leads to a new snapshot, a lost or silent connection to a new connection.
 */
export class StreamClient {
  /** Contents are out of date unless `isSynchronized('book')`. */
  readonly book = new OrderBook();
  readonly #options: StreamClientOptions;
  readonly #handlers: StreamHandlers;
  readonly #backoff: { readonly minBackoffMs: number; readonly maxBackoffMs: number };
  readonly #subscriptions: ReadonlyMap<ChannelKey, Subscription>;
  #viewer: boolean | undefined;
  #socket: WebSocket | null = null;
  #status: StreamStatus = 'closed';
  #attempt = 0;
  #connectedAt: number | null = null;
  #silenceLimitMs = CONNECT_TIMEOUT_MS;
  #quietLimitMs = QUIET_CONNECTING_MS;
  #attemptedAt = 0;
  #lastMessageAt: number | null = null;
  #watchdog: ReturnType<typeof setTimeout> | undefined;
  #reconnect: ReturnType<typeof setTimeout> | undefined;
  #seasonNumber: number | null = null;
  #lastTradeId: number | null = null;
  #lastFillTradeId: number | null = null;
  #openOrders = new Map<number, OpenOrder>();
  #hasAllOrders = true;
  #accountState: AccountState | null = null;

  constructor(options: StreamClientOptions) {
    this.#options = options;
    this.#handlers = options.handlers;
    this.#viewer = options.viewer;
    this.#backoff = {
      minBackoffMs: options.minBackoffMs ?? 250,
      maxBackoffMs: options.maxBackoffMs ?? 15_000,
    };
    this.#subscriptions = new Map(
      options.channels.map((name) => [
        channelKey(name),
        { name, isViewer: false, sequence: null, heartbeatsWaited: 0 },
      ]),
    );
  }

  get status(): StreamStatus {
    return this.#status;
  }

  /** Time of this device when the server was last heard, or `null` if it never was. */
  get lastMessageAt(): number | null {
    return this.#lastMessageAt;
  }

  /** Number of the season, or `null` before the first connection. */
  get seasonNumber(): number | null {
    return this.#seasonNumber;
  }

  get accountState(): AccountState | null {
    return this.#accountState;
  }

  /** True if the local copy continues the server's messages without a gap. */
  isSynchronized(channel: ChannelKey): boolean {
    return (this.#subscriptions.get(channel)?.sequence ?? null) !== null;
  }

  sequenceOf(channel: ChannelKey): number | null {
    return this.#subscriptions.get(channel)?.sequence ?? null;
  }

  start(): void {
    if (this.#socket === null && this.#reconnect === undefined) {
      this.#connect();
    }
  }

  close(): void {
    this.#stop('closed');
  }

  /**
   * Tells the server whether a person is watching, for example after a browser
   * tab was hidden. Only channels for which this changes are requested again.
   */
  setViewer(viewer: boolean): void {
    this.#viewer = viewer;
    if (this.#connectedAt === null) {
      return; // Part of the first requests on the next connection.
    }
    for (const [key, subscription] of this.#subscriptions) {
      if (isMarketData(subscription.name) && subscription.isViewer !== this.#countsAsViewer(key)) {
        this.#requestSnapshot(subscription);
      }
    }
  }

  /** Connects at once if the client is only waiting for its next attempt. */
  retryNow(): void {
    if (this.#reconnect !== undefined) {
      clearTimeout(this.#reconnect);
      this.#connect();
    }
  }

  /** Replaces the connection at once, for example after a change of the network. */
  reconnect(): void {
    if (this.#socket === null && this.#reconnect === undefined) {
      return; // Closed.
    }
    clearTimeout(this.#reconnect);
    this.#dropSocket();
    this.#connectedAt = null;
    this.#attempt = 0;
    this.#connect();
  }

  /**
   * For the moment in which a page or device wakes up. A connection that was silent for
   * too long is replaced without waiting for the timeout, whose timer has slept as well.
   */
  resume(): void {
    if (this.#socket === null) {
      this.retryNow();
    } else if (
      Date.now() - Math.max(this.#attemptedAt, this.#lastMessageAt ?? 0) >
      this.#quietLimitMs
    ) {
      this.reconnect();
    }
  }

  #connect(): void {
    this.#reconnect = undefined;
    this.#attempt += 1;
    this.#attemptedAt = Date.now();
    this.#quietLimitMs = QUIET_CONNECTING_MS;
    this.#setStatus('connecting');
    if (this.#status !== 'connecting') {
      return; // The status handler closed the client.
    }
    const url = this.#url();
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new (this.#options.webSocket ?? globalThis.WebSocket)(url);
    this.#socket = socket;
    this.#silenceLimitMs = CONNECT_TIMEOUT_MS;
    this.#resetWatchdog();

    socket.addEventListener('message', (event: { readonly data: unknown }) => {
      if (this.#socket === socket && typeof event.data === 'string') {
        this.#resetWatchdog();
        this.#lastMessageAt = Date.now();
        this.#receive(JSON.parse(event.data) as ServerMessage);
      }
    });
    socket.addEventListener('close', (event: { readonly code: number }) => {
      if (this.#socket === socket) {
        this.#disconnected(event.code);
      }
    });
    // A close event always follows.
    socket.addEventListener('error', () => undefined);
  }

  #disconnected(code: number | null): void {
    if (code === CloseCode.UNAUTHORIZED) {
      this.#stop('unauthorized');
      return;
    }
    this.#dropSocket();
    if (
      this.#connectedAt !== null &&
      performance.now() - this.#connectedAt >= STABLE_AFTER_MS
    ) {
      this.#attempt = 0;
    }
    const wasRefused = this.#connectedAt === null;
    this.#connectedAt = null;
    this.#reconnectAfter(
      reconnectDelay(this.#attempt + 1, this.#backoff, this.#options.random ?? Math.random),
    );
    this.#setStatus('disconnected');
    if (wasRefused) {
      void this.#findReason(this.#reconnect);
    }
  }

  #reconnectAfter(delayMs: number): void {
    clearTimeout(this.#reconnect);
    this.#reconnect = setTimeout(() => {
      this.#connect();
    }, delayMs);
  }

  /**
   * A WebSocket does not reveal why it was refused, but the server answers a plain
   * request to the same address with the reason. If it is a limit or a server that is
   * not ready, the next attempt waits as long as the server asks for.
   */
  async #findReason(attempt: ReturnType<typeof setTimeout> | undefined): Promise<void> {
    let retryAfterMs: number;
    let status: StreamStatus;
    try {
      const response = await (this.#options.fetch ?? globalThis.fetch)(this.#url(), {
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      });
      await response.body?.cancel();
      if (response.status === 429) {
        status = 'limited';
      } else if (response.ok || response.status >= 500) {
        // The server itself never answers with success here, but a loading page does.
        status = 'waking';
      } else {
        return;
      }
      retryAfterMs = retryAfterOf(response);
    } catch {
      return; // Not reachable at all, which the next attempt will find out.
    }
    if (attempt !== undefined && this.#reconnect === attempt) {
      this.#reconnectAfter(Math.max(retryAfterMs, this.#backoff.minBackoffMs));
      this.#setStatus(status);
    }
  }

  #url(): URL {
    const url = new URL(this.#options.baseUrl);
    url.pathname = STREAM_PATH;
    return url;
  }

  #stop(status: StreamStatus): void {
    clearTimeout(this.#reconnect);
    this.#reconnect = undefined;
    this.#dropSocket();
    this.#attempt = 0;
    this.#connectedAt = null;
    this.#setStatus(status);
  }

  /** Forgets the socket first, so that its late events are ignored. */
  #dropSocket(): void {
    clearTimeout(this.#watchdog);
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
    for (const subscription of this.#subscriptions.values()) {
      subscription.sequence = null;
    }
  }

  #resetWatchdog(): void {
    clearTimeout(this.#watchdog);
    this.#watchdog = setTimeout(() => {
      this.#disconnected(null);
    }, this.#silenceLimitMs);
  }

  #receive(message: ServerMessage): void {
    if (this.#connectedAt === null && message.type !== 'hello') {
      // The beginning is missing, so nothing was requested on this connection.
      this.#disconnected(null);
      return;
    }
    switch (message.type) {
      case 'hello':
        if (message.version !== PROTOCOL_VERSION) {
          this.#stop('unsupported');
          return;
        }
        this.#connectedAt = performance.now();
        this.#silenceLimitMs = message.heartbeatMs * MISSED_HEARTBEATS;
        this.#quietLimitMs = message.heartbeatMs * QUIET_HEARTBEATS;
        this.#resetWatchdog();
        this.#enterSeason(message);
        if (this.#options.token !== undefined) {
          this.#send({ type: 'auth', token: this.#options.token });
        }
        for (const subscription of this.#subscriptions.values()) {
          this.#requestSnapshot(subscription);
        }
        this.#setStatus('connected');
        break;
      case 'snapshot':
        this.#receiveSnapshot(message);
        break;
      case 'update':
        this.#receiveUpdate(message);
        break;
      case 'heartbeat':
        this.#receiveHeartbeat(message);
        break;
      case 'waking':
        this.#handlers.onWaking?.(message.isWaking);
        break;
      case 'error':
        this.#handlers.onError?.(message.code, message.message);
        break;
      default:
        // Confirmations, and message types added by newer servers.
        break;
    }
  }

  #enterSeason({ season, time }: HelloMessage): void {
    const isNew = this.#seasonNumber !== null && this.#seasonNumber !== season.number;
    this.#seasonNumber = season.number;
    if (isNew) {
      this.#lastTradeId = null;
      this.#lastFillTradeId = null;
    }
    this.#handlers.onSeason?.({ season, time, isNew });
  }

  #receiveSnapshot(message: SnapshotMessage): void {
    const subscription = this.#subscriptions.get(channelKey(message));
    if (subscription === undefined) {
      return;
    }
    subscription.sequence = message.sequence;
    switch (message.channel) {
      case 'book':
        this.book.replace(message);
        this.#handlers.onBook?.(this.book);
        break;
      case 'trades':
        this.#continueTrades(message);
        break;
      case 'candles': {
        const { interval, candles } = message;
        this.#handlers.onCandles?.({ interval, candles, isSnapshot: true });
        break;
      }
      case 'viewers':
        this.#handlers.onViewers?.(message.viewers);
        break;
      case 'account':
        this.#replaceAccount(message);
        break;
    }
  }

  #receiveUpdate(message: UpdateMessage): void {
    const key = channelKey(message);
    const subscription = this.#subscriptions.get(key);
    if (subscription === undefined || subscription.sequence === null) {
      return; // Sent before the snapshot that is on its way.
    }
    if (message.previous !== subscription.sequence) {
      this.#recoverFromGap(key, subscription);
      return;
    }
    subscription.sequence = message.sequence;
    switch (message.channel) {
      case 'book':
        this.book.update(message);
        this.#handlers.onBook?.(this.book);
        break;
      case 'trades':
        this.#lastTradeId = message.sequence;
        this.#handlers.onTrades?.({
          trades: message.trades,
          missed: 0,
          isInitial: false,
          referencePrice: message.referencePrice,
        });
        break;
      case 'candles': {
        const { interval, candles } = message;
        this.#handlers.onCandles?.({ interval, candles, isSnapshot: false });
        break;
      }
      case 'viewers':
        this.#handlers.onViewers?.(message.viewers);
        break;
      case 'account':
        this.#updateAccount(message);
        break;
    }
  }

  #receiveHeartbeat({ sequences }: HeartbeatMessage): void {
    for (const [key, subscription] of this.#subscriptions) {
      if (subscription.sequence !== null) {
        if (sequences[key] !== subscription.sequence) {
          this.#recoverFromGap(key, subscription);
        }
      } else {
        subscription.heartbeatsWaited += 1;
        if (subscription.heartbeatsWaited > 1) {
          this.#requestSnapshot(subscription);
        }
      }
    }
  }

  #recoverFromGap(key: ChannelKey, subscription: Subscription): void {
    this.#requestSnapshot(subscription);
    this.#handlers.onGap?.(key);
  }

  #requestSnapshot(subscription: Subscription): void {
    subscription.sequence = null;
    subscription.heartbeatsWaited = 0;
    subscription.isViewer = this.#countsAsViewer(channelKey(subscription.name));
    this.#send({
      type: 'subscribe',
      ...subscription.name,
      ...(this.#viewer !== undefined && { viewer: subscription.isViewer }),
    });
  }

  /**
   * One channel is enough to count the connection. If a choice was made, only the
   * first one carries it, so that a change costs a single snapshot.
   */
  #countsAsViewer(key: ChannelKey): boolean {
    if (this.#viewer === undefined) {
      return true;
    }
    const first = [...this.#subscriptions].find(([, { name }]) => isMarketData(name));
    return this.#viewer && first?.[0] === key;
  }

  /** Reports the trades of a snapshot that were not reported before. */
  #continueTrades({ sequence, trades, referencePrice }: TradesSnapshot): void {
    const last = this.#lastTradeId;
    this.#lastTradeId = sequence;
    // A lower ID than before means that the server has a new, empty log.
    if (last === null || sequence < last) {
      this.#handlers.onTrades?.({ trades, missed: 0, isInitial: true, referencePrice });
      return;
    }
    const fresh = trades.filter((trade) => trade.tradeId > last);
    if (fresh.length > 0) {
      const missed = sequence - last - fresh.length;
      this.#handlers.onTrades?.({ trades: fresh, missed, isInitial: false, referencePrice });
    }
  }

  #replaceAccount(message: AccountSnapshot): void {
    this.#openOrders = new Map(message.openOrders.map((order) => [order.orderId, order]));
    this.#hasAllOrders = !message.hasMoreOrders;
    const last = this.#lastFillTradeId;
    const { recentFills } = message;
    // Both fills of a self-trade share an ID, and always arrive together.
    const fresh = last === null ? recentFills : recentFills.filter((f) => f.tradeId > last);
    this.#lastFillTradeId = recentFills.at(-1)?.tradeId ?? last ?? 0;
    this.#publishAccount(message.account, {
      orders: [],
      fills: fresh,
      mayHaveMissedFills: last !== null && fresh.length === SNAPSHOT_FILLS,
      isInitial: last === null,
    });
  }

  #updateAccount({ account, orders, fills }: AccountUpdate): void {
    for (const { orderId, clientOrderId, side, price, quantity, ...order } of orders) {
      if (order.status === 'open' && price !== null) {
        const { remainingQuantity } = order;
        this.#openOrders.set(orderId, {
          orderId,
          clientOrderId,
          side,
          price,
          quantity,
          remainingQuantity,
        });
      } else {
        this.#openOrders.delete(orderId);
      }
    }
    this.#lastFillTradeId = fills.at(-1)?.tradeId ?? this.#lastFillTradeId;
    this.#publishAccount(account, {
      orders,
      fills,
      mayHaveMissedFills: false,
      isInitial: false,
    });
  }

  #publishAccount(
    account: Account,
    changes: Parameters<NonNullable<StreamHandlers['onAccount']>>[1],
  ): void {
    this.#accountState = {
      account,
      openOrders: this.#openOrders,
      hasAllOrders: this.#hasAllOrders,
    };
    this.#handlers.onAccount?.(this.#accountState, changes);
  }

  #send(message: ClientMessage): void {
    if (this.#socket?.readyState === 1) {
      this.#socket.send(JSON.stringify(message));
    }
  }

  #setStatus(status: StreamStatus): void {
    if (status !== this.#status) {
      this.#status = status;
      this.#handlers.onStatus?.(status);
    }
  }
}

/** Channels that make a connection a viewer. */
function isMarketData({ channel }: ChannelName): boolean {
  return channel !== 'viewers' && channel !== 'account';
}
