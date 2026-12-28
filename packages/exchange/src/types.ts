import type { EngineSnapshot, Side } from '@tickforge/engine';
import type { Rejection } from './errors.ts';

export type OrderType = 'limit' | 'ioc' | 'market';

/** Opens an account funded with newly issued play money and assets. */
export interface CreateAccountCommand {
  readonly type: 'createAccount';
  readonly cash: number;
  readonly asset: number;
  /**
   * Keeps the ID of an account from before this exchange began. Without it, the
   * sequence number of the command becomes the ID.
   */
  readonly accountId?: number;
}

export interface PlaceOrderCommand {
  readonly type: 'placeOrder';
  readonly accountId: number;
  /** Chosen by the client and unique within the account. */
  readonly clientOrderId: string;
  readonly orderType: OrderType;
  readonly side: Side;
  /** Limit price in ticks, or `null` for market orders. */
  readonly price: number | null;
  readonly quantity: number;
  /**
   * Set only on commands from before self-trades were prevented, so that they
   * have the same result as they had then.
   */
  readonly allowSelfTrade?: true;
}

export interface CancelOrderCommand {
  readonly type: 'cancelOrder';
  readonly accountId: number;
  readonly orderId: number;
}

export type ExchangeCommand = CreateAccountCommand | PlaceOrderCommand | CancelOrderCommand;

/** A command with its place in the total order. */
export interface SequencedCommand {
  /**
   * Consecutive from 1. It also becomes the ID of the account or order that the
   * command creates, which makes those IDs unique and increasing.
   */
  readonly sequence: number;
  /** Supplied by the caller and copied to trades. It never affects matching. */
  readonly timestamp: number;
  readonly command: ExchangeCommand;
}

export interface Balance {
  readonly available: number;
  /** Set aside for open orders. */
  readonly reserved: number;
}

export interface AccountView {
  readonly accountId: number;
  readonly cash: Balance;
  readonly asset: Balance;
}

export interface Fill {
  readonly tradeId: number;
  readonly price: number;
  readonly quantity: number;
}

/**
 * What happened to an order on entry. It never changes afterwards, so a retry
 * can be answered with it at any time.
 */
export interface Placement {
  readonly orderId: number;
  readonly clientOrderId: string;
  readonly type: OrderType;
  readonly side: Side;
  readonly price: number | null;
  readonly quantity: number;
  /** `cancelled` means that a remainder was neither filled nor put in the book. */
  readonly status: 'open' | 'filled' | 'cancelled' | 'rejected';
  /**
   * Present only if the remainder was cancelled because it would have traded with
   * an order of the same account. Otherwise there was nothing left to trade with.
   */
  readonly cancelReason?: 'selfTrade';
  readonly filledQuantity: number;
  readonly fills: readonly Fill[];
  /** Set only when the status is `rejected`. */
  readonly rejection: Rejection | null;
}

export interface Cancellation {
  readonly orderId: number;
  /** Quantity that was still open. */
  readonly cancelledQuantity: number;
}

/** A trade together with the resting order it was made against. */
export interface Execution {
  readonly trade: Trade;
  readonly makerOrderId: number;
}

export type Outcome =
  | { readonly type: 'accountCreated'; readonly account: AccountView }
  | {
      readonly type: 'orderPlaced';
      readonly placement: Placement;
      /** One for each fill of the placement, in the same order. */
      readonly executions: readonly Execution[];
    }
  | { readonly type: 'orderCancelled'; readonly cancellation: Cancellation }
  | { readonly type: 'rejected'; readonly rejection: Rejection };

/** Current state of an accepted order, open or closed. */
export interface OrderView {
  readonly orderId: number;
  readonly accountId: number;
  readonly clientOrderId: string;
  readonly side: Side;
  readonly price: number | null;
  readonly quantity: number;
  /** Zero once the order is filled or cancelled. */
  readonly remainingQuantity: number;
}

export interface OpenOrder {
  readonly orderId: number;
  readonly clientOrderId: string;
  readonly side: Side;
  readonly price: number;
  readonly quantity: number;
  readonly remainingQuantity: number;
}

export interface Trade {
  /** Consecutive from 1. */
  readonly tradeId: number;
  readonly price: number;
  readonly quantity: number;
  readonly takerSide: Side;
  readonly timestamp: number;
}

export interface AccountSnapshot extends AccountView {
  readonly openOrders: readonly OpenOrder[];
  readonly placements: readonly Placement[];
}

/** Complete state as plain data. */
export interface ExchangeSnapshot {
  readonly lastSequence: number;
  readonly lastTradeId: number;
  readonly cashSupply: number;
  readonly assetSupply: number;
  readonly orderCount: number;
  readonly accounts: readonly AccountSnapshot[];
  readonly recentTrades: readonly Trade[];
  readonly engine: EngineSnapshot;
}
