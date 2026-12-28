/** Data types shared by the HTTP API and the WebSocket stream. */

export type Side = 'buy' | 'sell';
export type OrderType = 'limit' | 'ioc' | 'market';

/** Price levels per side in the largest book the server publishes. */
export const MAX_BOOK_LEVELS = 100;

export interface PriceLevel {
  readonly price: number;
  readonly quantity: number;
  readonly orderCount: number;
}

/** Aggregated depth, best price first on both sides. */
export interface Book {
  readonly bids: readonly PriceLevel[];
  readonly asks: readonly PriceLevel[];
}

export interface Trade {
  /** Consecutive from 1 over the lifetime of the exchange. */
  readonly tradeId: number;
  readonly price: number;
  readonly quantity: number;
  readonly takerSide: Side;
  /** Milliseconds since the Unix epoch, as recorded in the command log. */
  readonly timestamp: number;
}

export const CANDLE_INTERVALS = { '1m': 60_000, '5m': 300_000, '15m': 900_000 } as const;
export type CandleInterval = keyof typeof CANDLE_INTERVALS;

/** Periods without trades have no candle. */
export interface Candle {
  /** Start of the period in milliseconds since the Unix epoch. */
  readonly openTime: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  /** Total traded quantity. */
  readonly volume: number;
  readonly tradeCount: number;
}

export interface Balance {
  readonly available: number;
  readonly reserved: number;
}

export interface Account {
  readonly accountId: number;
  readonly cash: Balance;
  readonly asset: Balance;
}

/** What the server knows about the sender of a request. Limits per address use it. */
export interface ClientInfo {
  readonly address: string;
  /** `proxy` if a proxy in front of the server told the address. */
  readonly source: 'proxy' | 'connection';
}

export interface NewAccount extends Account {
  readonly token: string;
}

export interface OrderRequest {
  readonly clientOrderId: string;
  readonly type: OrderType;
  readonly side: Side;
  /** Required for limit and IOC orders, forbidden for market orders. */
  readonly price?: number;
  readonly quantity: number;
  /**
   * Number of the season the order is meant for. In any other season it is refused,
   * so that a late retry cannot trade in a new market.
   */
  readonly season?: number;
}

/** What happened to an order on entry. */
export interface OrderResult {
  readonly orderId: number;
  readonly clientOrderId: string;
  readonly type: OrderType;
  readonly side: Side;
  readonly price: number | null;
  readonly quantity: number;
  /** `cancelled` means that a remainder was neither filled nor put in the book. */
  readonly status: 'open' | 'filled' | 'cancelled';
  /**
   * Present only if the remainder was cancelled because it would have traded with
   * an order of the same account.
   */
  readonly cancelReason?: 'selfTrade';
  readonly filledQuantity: number;
  readonly fills: readonly {
    readonly tradeId: number;
    readonly price: number;
    readonly quantity: number;
  }[];
}

export interface CancelResult {
  readonly orderId: number;
  readonly cancelledQuantity: number;
}

export interface OpenOrder {
  readonly orderId: number;
  readonly clientOrderId: string;
  readonly side: Side;
  readonly price: number;
  readonly quantity: number;
  readonly remainingQuantity: number;
}

export interface ErrorBody {
  readonly error: { readonly code: string; readonly message: string };
}
