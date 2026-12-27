import { describe, expect, it } from 'vitest';
import { MatchingEngine, replay } from '../../src/index.ts';
import { cancel, engineWith, ioc, limit, market } from '../support/commands.ts';

describe('replay', () => {
  it('reproduces events and state', () => {
    const log = [
      limit(1, 'buy', 100, 5),
      limit(2, 'sell', 100, 2),
      cancel(9),
      ioc(3, 'sell', 100, 9),
      limit(4, 'sell', 101, 4),
      market(5, 'buy', 1),
    ];
    const live = new MatchingEngine();
    const events = log.flatMap((command) => live.submit(command));

    const replayed = replay(log);

    expect(replayed.events).toEqual(events);
    expect(replayed.engine.snapshot()).toEqual(live.snapshot());
  });

  it('starts from an empty state', () => {
    const { engine, events } = replay([]);

    expect(events).toEqual([]);
    expect(engine.snapshot()).toEqual({ lastSequence: 0, lastOrderId: 0, bids: [], asks: [] });
  });
});

describe('snapshot', () => {
  it('lists open orders by price, then age', () => {
    const engine = engineWith(
      limit(1, 'buy', 99, 1),
      limit(2, 'buy', 100, 2),
      limit(3, 'buy', 99, 3),
      limit(4, 'sell', 102, 4),
      limit(5, 'sell', 101, 5),
    );

    expect(engine.snapshot()).toEqual({
      lastSequence: 10,
      lastOrderId: 5,
      bids: [
        { price: 100, orders: [{ orderId: 2, remaining: 2 }] },
        {
          price: 99,
          orders: [
            { orderId: 1, remaining: 1 },
            { orderId: 3, remaining: 3 },
          ],
        },
      ],
      asks: [
        { price: 101, orders: [{ orderId: 5, remaining: 5 }] },
        { price: 102, orders: [{ orderId: 4, remaining: 4 }] },
      ],
    });
  });

  it('is not affected by later commands', () => {
    const engine = engineWith(limit(1, 'buy', 100, 5));
    const before = engine.snapshot();

    engine.submit(market(2, 'sell', 3));

    expect(before.bids).toEqual([{ price: 100, orders: [{ orderId: 1, remaining: 5 }] }]);
  });
});
