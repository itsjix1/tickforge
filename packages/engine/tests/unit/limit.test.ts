import { describe, expect, it } from 'vitest';
import { MatchingEngine } from '../../src/index.ts';
import { cancel, engineWith, limit, trades } from '../support/commands.ts';

describe('limit orders', () => {
  it('rests on an empty book', () => {
    const engine = new MatchingEngine();

    expect(engine.submit(limit(1, 'buy', 100, 5))).toEqual([
      {
        type: 'accepted',
        sequence: 1,
        orderId: 1,
        orderType: 'limit',
        side: 'buy',
        price: 100,
        quantity: 5,
      },
      { type: 'rested', sequence: 2, orderId: 1, side: 'buy', price: 100, quantity: 5 },
    ]);
    expect(engine.bestBid()).toBe(100);
    expect(engine.bestAsk()).toBeNull();
    expect(engine.openOrderCount).toBe(1);
  });

  it('does not trade when prices do not cross', () => {
    const engine = engineWith(limit(1, 'sell', 101, 5));

    expect(trades(engine.submit(limit(2, 'buy', 100, 5)))).toEqual([]);
    expect([engine.bestBid(), engine.bestAsk()]).toEqual([100, 101]);
  });

  it('trades when prices are equal and removes both filled orders', () => {
    const engine = engineWith(limit(1, 'sell', 100, 5));

    expect(engine.submit(limit(2, 'buy', 100, 5)).slice(1)).toEqual([
      {
        type: 'trade',
        sequence: 4,
        price: 100,
        quantity: 5,
        makerOrderId: 1,
        takerOrderId: 2,
        takerSide: 'buy',
        makerRemaining: 0,
        takerRemaining: 0,
      },
    ]);
    expect(engine.openOrderCount).toBe(0);
    expect(engine.depth()).toEqual({ bids: [], asks: [] });
  });

  it.each([
    { maker: limit(1, 'sell', 95, 5), taker: limit(2, 'buy', 100, 5) },
    { maker: limit(1, 'buy', 105, 5), taker: limit(2, 'sell', 100, 5) },
  ])('gives a $taker.side taker the resting price', ({ maker, taker }) => {
    expect(trades(engineWith(maker).submit(taker))).toEqual([`${maker.price}x5 (1)`]);
  });

  it('rests the remainder after a partial fill', () => {
    const engine = engineWith(limit(1, 'sell', 100, 3));

    const events = engine.submit(limit(2, 'buy', 101, 10));

    expect(trades(events)).toEqual(['100x3 (1)']);
    expect(events.at(-1)).toMatchObject({ type: 'rested', price: 101, quantity: 7 });
    expect([engine.bestBid(), engine.bestAsk()]).toEqual([101, null]);
  });

  it('keeps a partially filled maker at the front of its queue', () => {
    const engine = engineWith(limit(1, 'sell', 100, 10), limit(2, 'sell', 100, 10));

    expect(trades(engine.submit(limit(3, 'buy', 100, 4)))).toEqual(['100x4 (1)']);
    expect(trades(engine.submit(limit(4, 'buy', 100, 8)))).toEqual(['100x6 (1)', '100x2 (2)']);
  });

  it('matches better prices first, then older orders', () => {
    const asks = engineWith(
      limit(1, 'sell', 102, 1),
      limit(2, 'sell', 101, 1),
      limit(3, 'sell', 100, 1),
      limit(4, 'sell', 101, 1),
    );
    expect(trades(asks.submit(limit(5, 'buy', 102, 4)))).toEqual([
      '100x1 (3)',
      '101x1 (2)',
      '101x1 (4)',
      '102x1 (1)',
    ]);

    const bids = engineWith(
      limit(1, 'buy', 98, 1),
      limit(2, 'buy', 99, 1),
      limit(3, 'buy', 100, 1),
      limit(4, 'buy', 99, 1),
    );
    expect(trades(bids.submit(limit(5, 'sell', 98, 4)))).toEqual([
      '100x1 (3)',
      '99x1 (2)',
      '99x1 (4)',
      '98x1 (1)',
    ]);
  });

  it('stops sweeping at its limit price', () => {
    const engine = engineWith(limit(1, 'sell', 100, 2), limit(2, 'sell', 102, 2));

    expect(trades(engine.submit(limit(3, 'buy', 101, 5)))).toEqual(['100x2 (1)']);
    expect([engine.bestBid(), engine.bestAsk()]).toEqual([101, 102]);
  });
});

describe('depth', () => {
  const engine = engineWith(
    limit(1, 'buy', 99, 5),
    limit(2, 'buy', 98, 1),
    limit(3, 'buy', 99, 7),
    limit(4, 'sell', 103, 2),
    limit(5, 'sell', 101, 4),
    limit(6, 'sell', 101, 6),
    cancel(6),
  );

  it('aggregates each level, best price first', () => {
    expect(engine.depth()).toEqual({
      bids: [
        { price: 99, quantity: 12, orderCount: 2 },
        { price: 98, quantity: 1, orderCount: 1 },
      ],
      asks: [
        { price: 101, quantity: 4, orderCount: 1 },
        { price: 103, quantity: 2, orderCount: 1 },
      ],
    });
  });

  it('limits the number of levels', () => {
    expect(engine.depth(1)).toEqual({
      bids: [{ price: 99, quantity: 12, orderCount: 2 }],
      asks: [{ price: 101, quantity: 4, orderCount: 1 }],
    });
    expect(engine.depth(0)).toEqual({ bids: [], asks: [] });
  });

  it('visits the orders of one side in the sequence in which they would trade', () => {
    const { bids, asks } = engine.snapshot();
    for (const [side, levels] of [['buy', bids], ['sell', asks]] as const) {
      expect([...engine.orders(side)]).toEqual(
        levels.flatMap(({ price, orders }) => orders.map((order) => ({ ...order, price }))),
      );
    }
  });
});
