import {
  channelKey,
  MAX_BOOK_LEVELS,
  SNAPSHOT_CANDLES,
  SNAPSHOT_ORDERS,
  SNAPSHOT_TRADES,
  type AccountFill,
  type Book,
  type Candle,
  type CandleInterval,
  type ChannelKey,
  type ChannelName,
  type OrderUpdate,
  type SnapshotMessage,
  type Trade,
  type UpdateMessage,
} from '@tickforge/protocol';
import type { AppliedCommand, StateListener } from '../sequencer.ts';
import type { ServerState } from '../state.ts';
import { diffLevels } from './book-diff.ts';
import { PacedTask } from './paced-task.ts';

const INTERVALS: readonly CandleInterval[] = ['1m', '5m', '15m'];

/** Keeps single messages small. All trades are sent, in several messages. */
const MAX_TRADES_PER_MESSAGE = 500;

export interface Subscriber {
  /** Must neither block nor throw. */
  send(message: string): void;
}

interface CandleView {
  readonly sequence: number;
  readonly candles: readonly Candle[];
}

interface AccountChannel {
  readonly subscribers: Set<Subscriber>;
  sequence: number;
  /** Changes since the last message, by order ID. */
  orders: Map<number, OrderUpdate>;
  fills: AccountFill[];
}

export interface FeedOptions {
  /** Minimum time between two updates of the book, candles or viewers. */
  readonly bookIntervalMs: number;
  /** Called after the state was lost. Every subscriber must be dropped. */
  readonly onLost: () => void;
}

/**
 * Turns applied commands into channel messages.
 *
 * It is told about commands only after they were committed and applied. Trades
 * and account changes are sent at once. Book, candles and viewers describe a
 * state, so several changes can be combined into one update without loss.
 *
 * Snapshots show exactly the state that the last update led to. That is why the
 * next update always continues from them, without a gap or a repetition.
 */
export class MarketFeed implements StateListener {
  readonly #onLost: () => void;
  readonly #subscribers = new Map<ChannelKey, Set<Subscriber>>();
  readonly #accounts = new Map<number, AccountChannel>();
  readonly #viewers = new Set<Subscriber>();
  /**
   * Sends trades and account changes. Sending to many clients takes time, so
   * the gap leaves at least half of the thread to the sequencer. Changes
   * collect in the meantime.
   */
  readonly #events = new PacedTask(
    () => {
      this.#publishTrades();
      this.#publishAccounts();
    },
    (lastDurationMs) => lastDurationMs,
  );
  readonly #views: PacedTask;

  #state: ServerState | null = null;
  #pendingTrades: Trade[] = [];
  #tradeSequence = 0;
  #book: Book & { readonly sequence: number } = { sequence: 0, bids: [], asks: [] };
  #candles: Record<CandleInterval, CandleView> = emptyCandles();
  #viewerCount = { sequence: 0, viewers: 0 };

  constructor({ bookIntervalMs, onLost }: FeedOptions) {
    this.#onLost = onLost;
    this.#views = new PacedTask(
      () => {
        this.#publishBook();
        this.#publishCandles();
        this.#publishViewers();
      },
      () => bookIntervalMs,
    );
  }

  get isReady(): boolean {
    return this.#state !== null;
  }

  onReady(state: ServerState): void {
    this.#state = state;
    this.#pendingTrades = [];
    this.#tradeSequence = state.exchange.lastTradeId;
    this.#book = { sequence: 0, ...state.exchange.depth(MAX_BOOK_LEVELS) };
    for (const interval of INTERVALS) {
      this.#candles[interval] = this.#viewCandles(state, interval);
    }
  }

  onApplied(commands: readonly AppliedCommand[]): void {
    const state = this.#state;
    if (state === null) {
      return;
    }
    for (const { entry, outcome } of commands) {
      if (outcome.type === 'orderPlaced') {
        for (const { trade } of outcome.executions) {
          this.#pendingTrades.push(trade);
        }
      }
      if (this.#accounts.size > 0) {
        this.#collectAccountChanges(state, { entry, outcome });
      }
    }
    this.#events.request();
    this.#views.request();
  }

  onLost(): void {
    this.close();
    this.#onLost();
  }

  /** Stops publishing until the next `onReady`. */
  close(): void {
    this.#state = null;
    this.#events.cancel();
    this.#views.cancel();
    this.#subscribers.clear();
    this.#accounts.clear();
    this.#viewers.clear();
    this.#viewerCount = { sequence: 0, viewers: 0 };
  }

  /**
   * Sends a snapshot and then every update. The caller has checked that the
   * account channel belongs to the subscriber.
   */
  subscribe(subscriber: Subscriber, name: ChannelName, accountId: number | null): void {
    const state = this.#state;
    if (state === null) {
      return;
    }
    if (name.channel === 'trades' || name.channel === 'account') {
      // The snapshot shows the current state, so earlier events must be out.
      this.#events.runNow();
    }
    let snapshot: SnapshotMessage;
    if (name.channel === 'account') {
      if (accountId === null) {
        return;
      }
      snapshot = this.#subscribeAccount(state, subscriber, accountId);
    } else {
      this.#subscribersOf(channelKey(name)).add(subscriber);
      snapshot = this.#publicSnapshot(state, name);
    }
    subscriber.send(JSON.stringify(snapshot));
  }

  unsubscribe(subscriber: Subscriber, name: ChannelName, accountId: number | null): void {
    if (name.channel !== 'account') {
      this.#subscribers.get(channelKey(name))?.delete(subscriber);
    } else if (accountId !== null) {
      const channel = this.#accounts.get(accountId);
      channel?.subscribers.delete(subscriber);
      if (channel?.subscribers.size === 0) {
        this.#accounts.delete(accountId);
      }
    }
  }

  setViewer(subscriber: Subscriber, isViewer: boolean): void {
    if (isViewer) {
      this.#viewers.add(subscriber);
    } else {
      this.#viewers.delete(subscriber);
    }
    if (this.#state !== null) {
      this.#views.request();
    }
  }

  /** Sequence of the last message sent on a channel. */
  sequenceOf(name: ChannelName, accountId: number | null): number {
    switch (name.channel) {
      case 'book':
        return this.#book.sequence;
      case 'trades':
        return this.#tradeSequence;
      case 'candles':
        return this.#candles[name.interval].sequence;
      case 'viewers':
        return this.#viewerCount.sequence;
      case 'account':
        return this.#accounts.get(accountId ?? 0)?.sequence ?? 0;
    }
  }

  #publicSnapshot(
    state: ServerState,
    name: Exclude<ChannelName, { channel: 'account' }>,
  ): SnapshotMessage {
    switch (name.channel) {
      case 'book':
        return { type: 'snapshot', channel: 'book', ...this.#book };
      case 'trades':
        return {
          type: 'snapshot',
          channel: 'trades',
          sequence: this.#tradeSequence,
          referencePrice: state.referencePrice,
          trades: state.exchange.recentTrades(SNAPSHOT_TRADES).reverse(),
        };
      case 'candles':
        return { type: 'snapshot', ...name, ...this.#candles[name.interval] };
      case 'viewers':
        return { type: 'snapshot', channel: 'viewers', ...this.#viewerCount };
    }
  }

  #subscribeAccount(
    state: ServerState,
    subscriber: Subscriber,
    accountId: number,
  ): SnapshotMessage {
    const account = state.exchange.account(accountId);
    if (account === null) {
      throw new Error(`Account ${accountId} does not exist`);
    }
    let channel = this.#accounts.get(accountId);
    if (channel === undefined) {
      channel = { subscribers: new Set(), sequence: 0, orders: new Map(), fills: [] };
      this.#accounts.set(accountId, channel);
    }
    channel.subscribers.add(subscriber);
    const orders = state.exchange.openOrders(accountId, SNAPSHOT_ORDERS + 1);
    return {
      type: 'snapshot',
      channel: 'account',
      sequence: channel.sequence,
      account,
      openOrders: orders.slice(0, SNAPSHOT_ORDERS),
      hasMoreOrders: orders.length > SNAPSHOT_ORDERS,
      recentFills: state.recentFills(accountId),
    };
  }

  #publishTrades(): void {
    const trades = this.#pendingTrades;
    this.#pendingTrades = [];
    if (trades.length === 0) {
      return;
    }
    const referencePrice = this.#state?.referencePrice ?? null;
    for (let start = 0; start < trades.length; start += MAX_TRADES_PER_MESSAGE) {
      const part = trades.slice(start, start + MAX_TRADES_PER_MESSAGE);
      const previous = this.#tradeSequence;
      this.#tradeSequence = previous + part.length;
      this.#broadcast('trades', {
        type: 'update',
        channel: 'trades',
        previous,
        sequence: this.#tradeSequence,
        referencePrice,
        trades: part,
      });
    }
  }

  #publishAccounts(): void {
    const state = this.#state;
    for (const [accountId, channel] of this.#accounts) {
      if (channel.orders.size === 0 && channel.fills.length === 0) {
        continue;
      }
      const account = state?.exchange.account(accountId) ?? null;
      if (account === null) {
        continue;
      }
      const previous = channel.sequence;
      channel.sequence += 1;
      const message: UpdateMessage = {
        type: 'update',
        channel: 'account',
        previous,
        sequence: channel.sequence,
        account,
        orders: [...channel.orders.values()],
        fills: channel.fills,
      };
      channel.orders = new Map();
      channel.fills = [];
      sendToAll(channel.subscribers, message);
    }
  }

  #publishBook(): void {
    if (this.#state === null) {
      return;
    }
    const next = this.#state.exchange.depth(MAX_BOOK_LEVELS);
    const bids = diffLevels(this.#book.bids, next.bids);
    const asks = diffLevels(this.#book.asks, next.asks);
    if (bids.length === 0 && asks.length === 0) {
      return;
    }
    const previous = this.#book.sequence;
    const sequence = previous + 1;
    this.#book = { sequence, ...next };
    this.#broadcast('book', { type: 'update', channel: 'book', previous, sequence, bids, asks });
  }

  #publishCandles(): void {
    const state = this.#state;
    if (state === null) {
      return;
    }
    for (const interval of INTERVALS) {
      const before = this.#candles[interval];
      const after = this.#viewCandles(state, interval);
      if (after.sequence === before.sequence) {
        continue;
      }
      this.#candles[interval] = after;
      // Only the last published candle can have changed since.
      const last = before.candles.at(-1);
      this.#broadcast(`candles:${interval}`, {
        type: 'update',
        channel: 'candles',
        interval,
        previous: before.sequence,
        sequence: after.sequence,
        candles: after.candles.filter(
          (candle) => last === undefined || (candle.openTime >= last.openTime && candle !== last),
        ),
      });
    }
  }

  #publishViewers(): void {
    const viewers = this.#viewers.size;
    if (viewers === this.#viewerCount.viewers) {
      return;
    }
    const previous = this.#viewerCount.sequence;
    const sequence = previous + 1;
    this.#viewerCount = { sequence, viewers };
    this.#broadcast('viewers', { type: 'update', channel: 'viewers', previous, sequence, viewers });
  }

  #viewCandles(state: ServerState, interval: CandleInterval): CandleView {
    return {
      sequence: state.exchange.lastTradeId,
      candles: state.candles[interval].latest(SNAPSHOT_CANDLES),
    };
  }

  /** Runs after a whole batch, so orders show their state at its end. */
  #collectAccountChanges(state: ServerState, { entry, outcome }: AppliedCommand): void {
    const { command } = entry;
    if (outcome.type === 'orderPlaced') {
      const { orderId, status, filledQuantity } = outcome.placement;
      if (status === 'rejected') {
        return;
      }
      this.#touchOrder(state, orderId, status, filledQuantity);
      for (const { makerOrderId } of outcome.executions) {
        const maker = state.exchange.order(makerOrderId);
        if (maker !== null) {
          const filled = maker.quantity - maker.remainingQuantity;
          this.#touchOrder(
            state,
            makerOrderId,
            maker.remainingQuantity === 0 ? 'filled' : 'open',
            filled,
          );
        }
      }
      for (const { accountId, fill } of state.fillsOf(outcome)) {
        this.#accounts.get(accountId)?.fills.push(fill);
      }
    } else if (outcome.type === 'orderCancelled' && command.type === 'cancelOrder') {
      const { orderId, cancelledQuantity } = outcome.cancellation;
      const order = state.exchange.order(orderId);
      if (order !== null) {
        this.#touchOrder(state, orderId, 'cancelled', order.quantity - cancelledQuantity);
      }
    }
  }

  #touchOrder(
    state: ServerState,
    orderId: number,
    status: OrderUpdate['status'],
    filledQuantity: number,
  ): void {
    const order = state.exchange.order(orderId);
    const channel = order === null ? undefined : this.#accounts.get(order.accountId);
    if (order === null || channel === undefined) {
      return;
    }
    const { accountId, clientOrderId, side, price, quantity, remainingQuantity } = order;
    const placement = state.exchange.findPlacement(accountId, clientOrderId);
    if (placement === null) {
      return;
    }
    channel.orders.set(orderId, {
      orderId,
      clientOrderId,
      type: placement.type,
      side,
      price,
      quantity,
      status,
      ...(status === 'cancelled' &&
        placement.cancelReason !== undefined && { cancelReason: placement.cancelReason }),
      filledQuantity,
      remainingQuantity,
    });
  }

  #subscribersOf(key: ChannelKey): Set<Subscriber> {
    let subscribers = this.#subscribers.get(key);
    if (subscribers === undefined) {
      subscribers = new Set();
      this.#subscribers.set(key, subscribers);
    }
    return subscribers;
  }

  #broadcast(key: ChannelKey, message: UpdateMessage): void {
    sendToAll(this.#subscribers.get(key), message);
  }
}

function sendToAll(subscribers: ReadonlySet<Subscriber> | undefined, message: UpdateMessage) {
  if (subscribers === undefined || subscribers.size === 0) {
    return;
  }
  const text = JSON.stringify(message);
  for (const subscriber of subscribers) {
    subscriber.send(text);
  }
}

function emptyCandles(): Record<CandleInterval, CandleView> {
  const empty: CandleView = { sequence: 0, candles: [] };
  return { '1m': empty, '5m': empty, '15m': empty };
}
