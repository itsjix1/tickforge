import { describe, expect, it } from 'vitest';
import { cancel, engineWith, ioc, limit, market, trades } from '../support/commands.ts';

describe('cancel', () => {
  it('removes an open order and its empty level', () => {
    const engine = engineWith(limit(1, 'buy', 100, 5));

    expect(engine.submit(cancel(1))).toEqual([
      {
        type: 'cancelled',
        sequence: 3,
        orderId: 1,
        side: 'buy',
        quantity: 5,
        reason: 'requested',
      },
    ]);
    expect(engine.bestBid()).toBeNull();
    expect(engine.openOrderCount).toBe(0);
  });

  it('reports only the quantity still open', () => {
    const engine = engineWith(limit(1, 'sell', 100, 5), market(2, 'buy', 2));

    expect(engine.submit(cancel(1))).toMatchObject([{ type: 'cancelled', quantity: 3 }]);
  });

  it.each([
    { position: 'first', target: 1, left: ['100x1 (2)', '100x1 (3)'] },
    { position: 'middle', target: 2, left: ['100x1 (1)', '100x1 (3)'] },
    { position: 'last', target: 3, left: ['100x1 (1)', '100x1 (2)'] },
  ])('preserves the queue after removing the $position order', ({ target, left }) => {
    const engine = engineWith(
      limit(1, 'sell', 100, 1),
      limit(2, 'sell', 100, 1),
      limit(3, 'sell', 100, 1),
      cancel(target),
    );

    expect(trades(engine.submit(market(4, 'buy', 5)))).toEqual(left);
  });

  it('can append to a queue after its last order was cancelled', () => {
    const engine = engineWith(
      limit(1, 'buy', 100, 1),
      limit(2, 'buy', 100, 1),
      cancel(2),
      limit(3, 'buy', 100, 1),
    );

    expect(trades(engine.submit(market(4, 'sell', 5)))).toEqual(['100x1 (1)', '100x1 (3)']);
  });

  it.each(['buy', 'sell'] as const)('removes any %s level: worst, middle or best', (side) => {
    for (const target of [1, 2, 3]) {
      const engine = engineWith(
        limit(1, side, 100, 1),
        limit(2, side, 101, 1),
        limit(3, side, 102, 1),
        cancel(target),
      );
      const { bids, asks } = engine.depth();
      const expected = [100, 101, 102].filter((price) => price !== 99 + target);

      expect((side === 'buy' ? bids : asks).map((level) => level.price)).toEqual(
        side === 'buy' ? expected.reverse() : expected,
      );
    }
  });

  it.each([
    { state: 'unknown', setup: [] },
    { state: 'already cancelled', setup: [limit(1, 'buy', 100, 1), cancel(1)] },
    { state: 'filled as maker', setup: [limit(1, 'buy', 100, 1), market(2, 'sell', 1)] },
    { state: 'an expired IOC', setup: [ioc(1, 'buy', 100, 1)] },
  ])('rejects an order that is $state', ({ setup }) => {
    expect(engineWith(...setup).submit(cancel(1))).toMatchObject([
      { type: 'rejected', orderId: 1, error: { code: 'ORDER_NOT_FOUND' } },
    ]);
  });
});
