import type { Side } from './types.ts';

/** An open order: a node in its price level's doubly linked FIFO queue. */
export interface RestingOrder {
  readonly id: number;
  readonly side: Side;
  readonly level: PriceLevel;
  remaining: number;
  previous: RestingOrder | null;
  next: RestingOrder | null;
}

/** All open orders at one price, and a node in its side's price tree. */
export interface PriceLevel {
  readonly price: number;
  quantity: number;
  orderCount: number;
  /** Oldest order, first to trade. */
  head: RestingOrder | null;
  tail: RestingOrder | null;
  /** Subtree of lower prices. */
  left: PriceLevel | null;
  /** Subtree of higher prices. */
  right: PriceLevel | null;
  height: number;
}

export function createLevel(price: number): PriceLevel {
  return {
    price,
    quantity: 0,
    orderCount: 0,
    head: null,
    tail: null,
    left: null,
    right: null,
    height: 1,
  };
}
