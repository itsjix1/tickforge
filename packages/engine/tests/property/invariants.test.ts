import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MatchingEngine, replay, type EngineSnapshot, type Side } from '../../src/index.ts';
import { commandLog } from '../support/arbitraries.ts';

const runs = { numRuns: 1_000 };

function openQuantities(snapshot: EngineSnapshot): Map<number, number> {
  return new Map(
    [...snapshot.bids, ...snapshot.asks].flatMap((level) =>
      level.orders.map((order) => [order.orderId, order.remaining] as const),
    ),
  );
}

describe('invariants', () => {
  it('never leaves the book crossed or locked', async () => {
    await fc.assert(
      fc.property(commandLog(), (log) => {
        const engine = new MatchingEngine();
        for (const command of log) {
          engine.submit(command);
          const bid = engine.bestBid() ?? Number.NEGATIVE_INFINITY;
          const ask = engine.bestAsk() ?? Number.POSITIVE_INFINITY;
          expect(bid).toBeLessThan(ask);
        }
      }),
      runs,
    );
  });

  it('conserves the quantity of every order', async () => {
    await fc.assert(
      fc.property(commandLog(), (log) => {
        const { engine, events } = replay(log);
        const unaccounted = new Map<number, number>();
        const subtract = (orderId: number, quantity: number) => {
          expect(quantity).toBeGreaterThan(0);
          unaccounted.set(orderId, (unaccounted.get(orderId) ?? Number.NaN) - quantity);
        };

        for (const event of events) {
          if (event.type === 'accepted') {
            unaccounted.set(event.orderId, event.quantity);
          } else if (event.type === 'trade') {
            subtract(event.makerOrderId, event.quantity);
            subtract(event.takerOrderId, event.quantity);
            expect(event.makerRemaining).toBe(unaccounted.get(event.makerOrderId));
            expect(event.takerRemaining).toBe(unaccounted.get(event.takerOrderId));
          } else if (event.type === 'cancelled') {
            subtract(event.orderId, event.quantity);
          }
        }

        const stillOpen = new Map([...unaccounted].filter(([, quantity]) => quantity !== 0));
        expect(stillOpen).toEqual(openQuantities(engine.snapshot()));
        expect(engine.openOrderCount).toBe(stillOpen.size);
      }),
      runs,
    );
  });

  it('fills the best price first and the oldest order within a price', async () => {
    await fc.assert(
      fc.property(commandLog(), (log) => {
        // Rebuilt from events alone. Insertion order is arrival order.
        const open = new Map<number, { side: Side; price: number }>();
        const limits = new Map<number, number | null>();

        for (const event of replay(log).events) {
          if (event.type === 'accepted') {
            limits.set(event.orderId, event.price);
          } else if (event.type === 'rested') {
            open.set(event.orderId, { side: event.side, price: event.price });
          } else if (event.type === 'cancelled') {
            open.delete(event.orderId);
          } else if (event.type === 'trade') {
            const buying = event.takerSide === 'buy';
            const candidates = [...open].filter(([, order]) => order.side !== event.takerSide);
            const prices = candidates.map(([, order]) => order.price);
            const best = buying ? Math.min(...prices) : Math.max(...prices);
            const oldest = candidates.find(([, order]) => order.price === best);

            expect(event.price).toBe(best);
            expect(event.makerOrderId).toBe(oldest?.[0]);

            const limit = limits.get(event.takerOrderId) ?? null;
            if (limit !== null) {
              expect(buying ? event.price <= limit : event.price >= limit).toBe(true);
            }
            if (event.makerRemaining === 0) {
              open.delete(event.makerOrderId);
            }
          }
        }
      }),
      runs,
    );
  });

  it('numbers events consecutively and answers every command', async () => {
    await fc.assert(
      fc.property(commandLog(), (log) => {
        const engine = new MatchingEngine();
        let sequence = 0;
        for (const command of log) {
          const events = engine.submit(command);
          expect(events.length).toBeGreaterThan(0);
          for (const event of events) {
            sequence += 1;
            expect(event.sequence).toBe(sequence);
          }
        }
      }),
      runs,
    );
  });

  it('replays a log to identical events and state', async () => {
    await fc.assert(
      fc.property(commandLog(), (log) => {
        const live = new MatchingEngine();
        const events = log.flatMap((command) => live.submit(Object.freeze({ ...command })));

        const serialized = JSON.stringify(log);
        const replayed = replay(log);

        expect(JSON.stringify(replayed.events)).toBe(JSON.stringify(events));
        expect(replayed.engine.snapshot()).toEqual(live.snapshot());
        expect(JSON.stringify(log)).toBe(serialized);
      }),
      runs,
    );
  });
});
