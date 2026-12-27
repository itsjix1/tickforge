import type { Account, OpenOrder } from '@tickforge/client';
import { describe, expect, it } from 'vitest';
import { seededRandom } from '../src/random.ts';
import { marketMaker } from '../src/strategies/market-maker.ts';
import { randomTrader } from '../src/strategies/random-trader.ts';
import type { Plan, Situation } from '../src/strategies/strategy.ts';
import { SLOW_TRADES, trendFollower } from '../src/strategies/trend-follower.ts';

const account = (cash: number, asset: number): Account => ({
  accountId: 1,
  cash: { available: cash, reserved: 0 },
  asset: { available: asset, reserved: 0 },
});
const level = (price: number) => ({ price, quantity: 100, orderCount: 1 });

const situation = (changes: Partial<Situation> = {}): Situation => ({
  fairPrice: 10_000,
  book: { bids: [level(9_990)], asks: [level(10_010)] },
  prices: [],
  account: account(100_000_000, 10_000),
  openOrders: [],
  random: seededRandom(1),
  ...changes,
});

const total = ({ place }: Plan, side: 'buy' | 'sell') =>
  place.filter((quote) => quote.side === side).reduce((sum, quote) => sum + quote.quantity, 0);
const best = ({ place }: Plan, side: 'buy' | 'sell') => {
  const prices = place.filter((quote) => quote.side === side).map((quote) => quote.price);
  return side === 'buy' ? Math.max(...prices) : Math.min(...prices);
};
const asOrders = ({ place }: Plan): OpenOrder[] =>
  place.map(({ side, price, quantity }, index) => ({
    orderId: index + 1,
    clientOrderId: `o${index}`,
    side,
    price,
    quantity,
    remainingQuantity: quantity,
  }));

describe('market maker', () => {
  it('quotes both sides around the fair price', () => {
    const plan = marketMaker(situation());
    expect(plan.place).toHaveLength(8);
    expect(best(plan, 'buy')).toBeLessThan(10_000);
    expect(best(plan, 'sell')).toBeGreaterThan(10_000);
    expect(total(plan, 'buy')).toBeCloseTo(total(plan, 'sell'), -1);
  });

  it('leans against its inventory and stops at the limit', () => {
    const neutral = marketMaker(situation());
    const long = marketMaker(situation({ account: account(60_000_000, 14_000) }));
    expect(best(long, 'buy')).toBeLessThan(best(neutral, 'buy'));
    expect(best(long, 'sell')).toBeLessThan(best(neutral, 'sell'));
    expect(total(long, 'buy')).toBeLessThan(total(long, 'sell'));

    const full = marketMaker(situation({ account: account(10_000_000, 19_000) }));
    expect([total(full, 'buy'), total(full, 'sell') > 0]).toEqual([0, true]);
    const empty = marketMaker(situation({ account: account(190_000_000, 1_000) }));
    expect([total(empty, 'sell'), total(empty, 'buy') > 0]).toEqual([0, true]);
  });

  it('keeps good quotes and replaces only outdated ones', () => {
    const openOrders = asOrders(marketMaker(situation()));
    expect(marketMaker(situation({ openOrders }))).toEqual({ cancel: [], place: [] });

    const moved = marketMaker(situation({ openOrders, fairPrice: 10_100 }));
    expect(moved.cancel).toHaveLength(8);
    expect(moved.place).toHaveLength(8);

    const [first, ...others] = openOrders;
    expect(first).toBeDefined();
    const used = [{ ...first, remainingQuantity: 1 } as OpenOrder, ...others];
    const plan = marketMaker(situation({ openOrders: used }));
    expect([plan.cancel, plan.place.length]).toEqual([[1], 1]);
  });
});

it('random traders use both sides and both kinds of orders, with bounded prices', () => {
  const random = seededRandom(3);
  const quotes = Array.from({ length: 300 }, () => randomTrader(situation({ random }))).flatMap(
    (plan) => plan.place,
  );
  expect(new Set(quotes.map(({ side, type }) => `${side} ${type}`)).size).toBe(4);
  for (const { price, quantity } of quotes) {
    expect(Math.abs(price / 10_000 - 1)).toBeLessThan(0.005);
    expect(quantity).toBeGreaterThanOrEqual(1);
    expect(quantity).toBeLessThanOrEqual(81);
  }
  const crowded = asOrders(marketMaker(situation()));
  expect(randomTrader(situation({ openOrders: crowded })).cancel.length).toBeGreaterThanOrEqual(4);
});

it('the trend follower buys rising and sells falling prices up to its target', () => {
  const rising = Array.from({ length: SLOW_TRADES }, (_, index) => 9_900 + index * 3);
  const falling = rising.toReversed();
  expect(trendFollower(situation({ prices: rising })).place).toMatchObject([
    { type: 'ioc', side: 'buy' },
  ]);
  expect(trendFollower(situation({ prices: falling })).place).toMatchObject([
    { type: 'ioc', side: 'sell' },
  ]);
  const invested = account(10_000_000, 19_000);
  expect(trendFollower(situation({ prices: rising, account: invested })).place).toEqual([]);
  expect(trendFollower(situation({ prices: rising.map(() => 10_000) })).place).toEqual([]);
  expect(trendFollower(situation({ prices: rising.slice(1) })).place).toEqual([]);
});
