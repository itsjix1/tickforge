import type { Account, Book, OpenOrder, Side } from '@tickforge/client';
import type { Random } from '../random.ts';

export interface MarketView {
  readonly fairPrice: number;
  readonly book: Book;
  /** Prices of recent trades, oldest first. */
  readonly prices: readonly number[];
}

/** What a strategy knows when it decides. */
export interface Situation extends MarketView {
  readonly account: Account;
  /** Own open orders, oldest first. */
  readonly openOrders: readonly OpenOrder[];
  readonly random: Random;
}

export interface Quote {
  readonly type: 'limit' | 'ioc';
  readonly side: Side;
  readonly price: number;
  readonly quantity: number;
}

/** Orders to cancel first and to place then. */
export interface Plan {
  readonly cancel: readonly number[];
  readonly place: readonly Quote[];
}

/**
 * Strategies are pure functions. They may ask for more than the account can
 * pay for: the trader reduces or skips such orders.
 */
export type Strategy = (situation: Situation) => Plan;

export const NOTHING: Plan = { cancel: [], place: [] };

export interface Portfolio {
  /** Cash plus the asset at the given price, reserved amounts included. */
  readonly value: number;
  /** Share of the value that is held in the asset, from 0 to 1. */
  readonly assetShare: number;
}

export function valueOf({ cash, asset }: Account, price: number): Portfolio {
  const assetValue = (asset.available + asset.reserved) * price;
  const value = cash.available + cash.reserved + assetValue;
  return { value, assetShare: value === 0 ? 0 : assetValue / value };
}
