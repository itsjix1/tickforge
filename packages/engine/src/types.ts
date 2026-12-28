import type { EngineError } from './errors.ts';

export type Side = 'buy' | 'sell';

/** Rests on the book until filled or cancelled (GTC). */
export interface LimitCommand {
  readonly type: 'limit';
  readonly orderId: number;
  readonly side: Side;
  /** Limit price in ticks. */
  readonly price: number;
  readonly quantity: number;
}

/** Fills what it can at `price` or better, then cancels the remainder. */
export interface IocCommand {
  readonly type: 'ioc';
  readonly orderId: number;
  readonly side: Side;
  /** Limit price in ticks. */
  readonly price: number;
  readonly quantity: number;
}

/** Fills what it can at any price, then cancels the remainder. */
export interface MarketCommand {
  readonly type: 'market';
  readonly orderId: number;
  readonly side: Side;
  readonly quantity: number;
}

export interface CancelCommand {
  readonly type: 'cancel';
  readonly orderId: number;
}

/**
 * Decides whether the incoming order may trade with a resting order. It must
 * depend only on earlier commands, so that a log always replays to equal state.
 */
export type MakerCheck = (makerOrderId: number) => boolean;

/** One resting order, as seen by `MatchingEngine.orders`. */
export interface RestingOrderView {
  readonly orderId: number;
  readonly price: number;
  readonly remaining: number;
}

export type OrderCommand = LimitCommand | IocCommand | MarketCommand;
export type Command = OrderCommand | CancelCommand;

export interface AcceptedEvent {
  readonly type: 'accepted';
  readonly sequence: number;
  readonly orderId: number;
  readonly orderType: OrderCommand['type'];
  readonly side: Side;
  /** `null` for market orders. */
  readonly price: number | null;
  readonly quantity: number;
}

export interface TradeEvent {
  readonly type: 'trade';
  readonly sequence: number;
  /** Always the maker's resting price. */
  readonly price: number;
  readonly quantity: number;
  readonly makerOrderId: number;
  readonly takerOrderId: number;
  readonly takerSide: Side;
  readonly makerRemaining: number;
  readonly takerRemaining: number;
}

/** The unfilled part of a limit order joined the book. */
export interface RestedEvent {
  readonly type: 'rested';
  readonly sequence: number;
  readonly orderId: number;
  readonly side: Side;
  readonly price: number;
  readonly quantity: number;
}

export interface CancelledEvent {
  readonly type: 'cancelled';
  readonly sequence: number;
  readonly orderId: number;
  readonly side: Side;
  /** Quantity that was still open and will never trade. */
  readonly quantity: number;
  /**
   * `unfilled` marks the remainder of an IOC or market order, `refusedMaker` the
   * remainder of any order that met a resting order it must not trade with.
   */
  readonly reason: 'requested' | 'unfilled' | 'refusedMaker';
}

export interface RejectedEvent {
  readonly type: 'rejected';
  readonly sequence: number;
  /** `null` when the command did not carry a valid order ID. */
  readonly orderId: number | null;
  readonly error: EngineError;
}

export type EngineEvent =
  | AcceptedEvent
  | TradeEvent
  | RestedEvent
  | CancelledEvent
  | RejectedEvent;

export interface DepthLevel {
  readonly price: number;
  readonly quantity: number;
  readonly orderCount: number;
}

/** Aggregated book, best price first on both sides. */
export interface Depth {
  readonly bids: readonly DepthLevel[];
  readonly asks: readonly DepthLevel[];
}

export interface OrderSnapshot {
  readonly orderId: number;
  readonly remaining: number;
}

export interface LevelSnapshot {
  readonly price: number;
  /** Oldest order first. */
  readonly orders: readonly OrderSnapshot[];
}

/** Complete engine state, best price first on both sides. */
export interface EngineSnapshot {
  readonly lastSequence: number;
  readonly lastOrderId: number;
  readonly bids: readonly LevelSnapshot[];
  readonly asks: readonly LevelSnapshot[];
}
