import type {
  Account,
  Book,
  Candle,
  CandleInterval,
  OpenOrder,
  OrderType,
  PriceLevel,
  Side,
  Trade,
} from './market.ts';
import type { Season } from './portfolio.ts';

/**
 * Changes only when existing clients would break. Clients must ignore message
 * types and fields that they do not know.
 */
export const PROTOCOL_VERSION = 1;
export const STREAM_PATH = '/v1/stream';

/** Largest message a client may send, in bytes. */
export const MAX_CLIENT_MESSAGE_BYTES = 4_096;
export const SNAPSHOT_TRADES = 100;
export const SNAPSHOT_CANDLES = 100;
export const SNAPSHOT_FILLS = 100;
export const SNAPSHOT_ORDERS = 1_000;

/** WebSocket close codes with a meaning specific to this protocol. */
export const CloseCode = {
  /** The server is shutting down. */
  GOING_AWAY: 1001,
  /** The state was rebuilt or a season began. Reconnect and subscribe again. */
  RESTARTING: 1012,
  INVALID_MESSAGE: 4000,
  /** The token is unknown. Reconnecting with it is pointless. */
  UNAUTHORIZED: 4001,
  /** The client did not read fast enough and its buffer is full. */
  SLOW_CONSUMER: 4002,
  /** The client sent too many messages. */
  RATE_LIMITED: 4003,
} as const;

/** Identifies one stream of messages with its own sequence numbers. */
export type ChannelName =
  | { readonly channel: 'book' }
  | { readonly channel: 'trades' }
  | { readonly channel: 'candles'; readonly interval: CandleInterval }
  | { readonly channel: 'viewers' }
  | { readonly channel: 'account' };

export type Channel = ChannelName['channel'];

/** Key of a channel in a heartbeat, such as `book` or `candles:1m`. */
export type ChannelKey = Exclude<Channel, 'candles'> | `candles:${CandleInterval}`;

export function channelKey(name: ChannelName): ChannelKey {
  return name.channel === 'candles' ? `candles:${name.interval}` : name.channel;
}

/** Must be the first message on a connection, if it is sent at all. */
export interface AuthMessage {
  readonly type: 'auth';
  readonly token: string;
}

/**
 * Answered with a snapshot. Subscribing again to the same channel requests a
 * new snapshot, which is how a client resynchronizes.
 */
export type SubscribeMessage = ChannelName & {
  readonly type: 'subscribe';
  /** False if no person is watching. Such subscriptions are not viewers. */
  readonly viewer?: boolean;
};

export type UnsubscribeMessage = ChannelName & { readonly type: 'unsubscribe' };

export type ClientMessage = AuthMessage | SubscribeMessage | UnsubscribeMessage;

export interface HelloMessage {
  readonly type: 'hello';
  readonly version: number;
  /** The server sends at least one message in this time. */
  readonly heartbeatMs: number;
  /** The server's clock, against which the end of the season can be measured. */
  readonly time: number;
  /** As of this moment. The end of the season closes the connection. */
  readonly season: Season;
}

export interface AuthenticatedMessage {
  readonly type: 'authenticated';
  readonly accountId: number;
}

/**
 * Lists the current sequence of every subscription, so that a client notices a
 * missed message even if nothing follows it.
 */
export interface HeartbeatMessage {
  readonly type: 'heartbeat';
  readonly sequences: Readonly<Partial<Record<ChannelKey, number>>>;
}

/** A request was refused. The connection stays open unless a close follows. */
export interface ErrorMessage {
  readonly type: 'error';
  readonly code:
    | 'INVALID_MESSAGE'
    | 'UNAUTHORIZED'
    | 'SUBSCRIPTION_LIMIT'
    | 'NOT_SUBSCRIBED'
    | 'RATE_LIMITED';
  readonly message: string;
}

export type UnsubscribedMessage = ChannelName & { readonly type: 'unsubscribed' };

/**
 * The database of the server was asleep, and commands wait until it is awake. Market
 * data stays valid in the meantime. Sent only if it takes long enough to be noticed.
 */
export interface WakingMessage {
  readonly type: 'waking';
  readonly isWaking: boolean;
}

/** Replaces everything the client knows about the channel. */
interface Snapshot {
  readonly type: 'snapshot';
  readonly sequence: number;
}

/**
 * Applies only to the state with the sequence `previous`. Any other local
 * sequence means that a message was missed.
 */
interface Update {
  readonly type: 'update';
  readonly previous: number;
  readonly sequence: number;
}

/** Up to `MAX_BOOK_LEVELS` levels per side. */
export type BookSnapshot = Snapshot & Book & { readonly channel: 'book' };

/** Changed levels in no particular order. Quantity zero removes the level. */
export interface BookUpdate extends Update {
  readonly channel: 'book';
  readonly bids: readonly PriceLevel[];
  readonly asks: readonly PriceLevel[];
}

/** The sequence is the ID of the last trade. Trades are ordered by ID. */
export interface TradesSnapshot extends Snapshot {
  readonly channel: 'trades';
  /** Current price for valuations. It changes only when there are new trades. */
  readonly referencePrice: number | null;
  readonly trades: readonly Trade[];
}

/** Contains every trade after `previous`. */
export interface TradesUpdate extends Update {
  readonly channel: 'trades';
  readonly referencePrice: number | null;
  readonly trades: readonly Trade[];
}

/** The sequence is the ID of the last trade included. Oldest candle first. */
export interface CandlesSnapshot extends Snapshot {
  readonly channel: 'candles';
  readonly interval: CandleInterval;
  readonly candles: readonly Candle[];
}

/** New and changed candles. Each replaces the one with the same open time. */
export interface CandlesUpdate extends Update {
  readonly channel: 'candles';
  readonly interval: CandleInterval;
  readonly candles: readonly Candle[];
}

/** Connections on which a person watches market data. */
export interface ViewersSnapshot extends Snapshot {
  readonly channel: 'viewers';
  readonly viewers: number;
}

export interface ViewersUpdate extends Update {
  readonly channel: 'viewers';
  readonly viewers: number;
}

export interface AccountFill {
  readonly tradeId: number;
  readonly orderId: number;
  readonly side: Side;
  readonly price: number;
  readonly quantity: number;
  readonly role: 'maker' | 'taker';
  readonly timestamp: number;
}

export interface OrderUpdate {
  readonly orderId: number;
  readonly clientOrderId: string;
  readonly type: OrderType;
  readonly side: Side;
  readonly price: number | null;
  readonly quantity: number;
  readonly status: 'open' | 'filled' | 'cancelled';
  /** As in `OrderResult`. */
  readonly cancelReason?: 'selfTrade';
  readonly filledQuantity: number;
  /** Quantity still on the book. Zero unless the order is open. */
  readonly remainingQuantity: number;
}

export interface AccountSnapshot extends Snapshot {
  readonly channel: 'account';
  readonly account: Account;
  /** Oldest first, up to `SNAPSHOT_ORDERS`. */
  readonly openOrders: readonly OpenOrder[];
  /** True if there are more open orders. `GET /v1/orders` lists them all. */
  readonly hasMoreOrders: boolean;
  /** The latest fills, oldest first, up to `SNAPSHOT_FILLS`. */
  readonly recentFills: readonly AccountFill[];
}

export interface AccountUpdate extends Update {
  readonly channel: 'account';
  /** Balances after all changes in this message. */
  readonly account: Account;
  /** Final state of every order that changed. */
  readonly orders: readonly OrderUpdate[];
  /** Every fill since the previous message, oldest first. */
  readonly fills: readonly AccountFill[];
}

export type SnapshotMessage =
  | BookSnapshot
  | TradesSnapshot
  | CandlesSnapshot
  | ViewersSnapshot
  | AccountSnapshot;

export type UpdateMessage =
  | BookUpdate
  | TradesUpdate
  | CandlesUpdate
  | ViewersUpdate
  | AccountUpdate;

export type ServerMessage =
  | HelloMessage
  | AuthenticatedMessage
  | HeartbeatMessage
  | ErrorMessage
  | UnsubscribedMessage
  | WakingMessage
  | SnapshotMessage
  | UpdateMessage;
