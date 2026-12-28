import { describe, expect, it } from 'vitest';
import { MatchingEngine } from '../../src/index.ts';
import { engineWith, ioc, limit, market, trades } from '../support/commands.ts';

describe('IOC orders', () => {
  it('fills completely without a cancellation', () => {
    const engine = engineWith(limit(1, 'sell', 100, 5));

    const events = engine.submit(ioc(2, 'buy', 100, 5));

    expect(events.map((event) => event.type)).toEqual(['accepted', 'trade']);
    expect(engine.openOrderCount).toBe(0);
  });

  it.each([
    { side: 'buy', makers: [100, 102], price: 101 },
    { side: 'sell', makers: [102, 100], price: 101 },
  ] as const)('respects its $side limit and cancels the rest', ({ side, makers, price }) => {
    const other = side === 'buy' ? 'sell' : 'buy';
    const engine = engineWith(limit(1, other, makers[0], 2), limit(2, other, makers[1], 2));

    const events = engine.submit(ioc(3, side, price, 5));

    expect(trades(events)).toEqual([`${makers[0]}x2 (1)`]);
    expect(events.at(-1)).toEqual({
      type: 'cancelled',
      sequence: 7,
      orderId: 3,
      side,
      quantity: 3,
      reason: 'unfilled',
    });
    expect(engine.openOrderCount).toBe(1);
  });

  it('never rests when nothing matches', () => {
    const engine = new MatchingEngine();

    const events = engine.submit(ioc(1, 'buy', 100, 5));

    expect(events.map((event) => event.type)).toEqual(['accepted', 'cancelled']);
    expect(engine.bestBid()).toBeNull();
  });
});

describe('market orders', () => {
  it.each(['buy', 'sell'] as const)('sweeps every level for a %s', (side) => {
    const other = side === 'buy' ? 'sell' : 'buy';
    const engine = engineWith(limit(1, other, 1, 2), limit(2, other, 1_000_000, 2));

    const events = engine.submit(market(3, side, 4));

    const sweep = ['1x2 (1)', '1000000x2 (2)'];
    expect(trades(events)).toEqual(side === 'buy' ? sweep : sweep.reverse());
    expect(events[0]).toMatchObject({ type: 'accepted', orderType: 'market', price: null });
    expect(engine.openOrderCount).toBe(0);
  });

  it('cancels what the book cannot fill', () => {
    const engine = engineWith(limit(1, 'buy', 100, 2));

    const events = engine.submit(market(2, 'sell', 5));

    expect(trades(events)).toEqual(['100x2 (1)']);
    expect(events.at(-1)).toMatchObject({ type: 'cancelled', quantity: 3, reason: 'unfilled' });
    expect(engine.bestAsk()).toBeNull();
  });

  it('is cancelled in full on an empty book', () => {
    const events = new MatchingEngine().submit(market(1, 'buy', 5));

    expect(events.map((event) => event.type)).toEqual(['accepted', 'cancelled']);
    expect(events.at(-1)).toMatchObject({ quantity: 5, reason: 'unfilled' });
  });

  it('leaves a larger maker on the book', () => {
    const engine = engineWith(limit(1, 'sell', 100, 9));

    engine.submit(market(2, 'buy', 4));

    expect(engine.depth().asks).toEqual([{ price: 100, quantity: 5, orderCount: 1 }]);
  });
});

describe('refused makers', () => {
  it.each([
    ['limit', limit(4, 'buy', 102, 9)],
    ['IOC', ioc(4, 'buy', 102, 9)],
    ['market', market(4, 'buy', 9)],
  ] as const)('end a %s order without skipping or resting', (_name, command) => {
    const engine = engineWith(
      limit(1, 'sell', 100, 2),
      limit(2, 'sell', 101, 3),
      limit(3, 'sell', 101, 4),
    );

    const events = engine.submit(command, (makerOrderId) => makerOrderId !== 2);

    expect(trades(events)).toEqual(['100x2 (1)']);
    expect(events.at(-1)).toMatchObject({ type: 'cancelled', quantity: 7, reason: 'refusedMaker' });
    expect(engine.snapshot()).toMatchObject({
      bids: [],
      asks: [{ price: 101, orders: [{ orderId: 2, remaining: 3 }, { orderId: 3, remaining: 4 }] }],
    });
  });

  it('do not matter behind the price or the quantity of an order', () => {
    const engine = engineWith(limit(1, 'sell', 100, 2), limit(2, 'sell', 101, 3));
    const refuseSecond = (makerOrderId: number) => makerOrderId !== 2;

    expect(engine.submit(market(3, 'buy', 1), refuseSecond)).toHaveLength(2);
    expect(engine.submit(limit(4, 'buy', 100, 5), refuseSecond).at(-1)).toMatchObject({
      type: 'rested',
      quantity: 4,
    });
  });
});
