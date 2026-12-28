import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MatchingEngine, type EngineEvent, type EngineSnapshot } from '../../src/index.ts';
import { commandLog } from '../support/arbitraries.ts';
import { ReferenceMatcher } from '../support/reference-matcher.ts';

/** Error wording is not part of the comparison; codes are. */
function withoutMessages(events: readonly EngineEvent[]) {
  return events.map((event) =>
    event.type === 'rejected' ? { ...event, error: event.error.code } : event,
  );
}

function aggregate(levels: EngineSnapshot['bids']) {
  return levels.map(({ price, orders }) => ({
    price,
    quantity: orders.reduce((total, order) => total + order.remaining, 0),
    orderCount: orders.length,
  }));
}

describe('reference comparison', () => {
  it.each([
    { book: 'long queues', maxPrice: 12, owners: 0 },
    { book: 'many price levels', maxPrice: 1_000, owners: 0 },
    { book: 'refused makers', maxPrice: 12, owners: 3 },
  ])('matches the naive matcher after every command: $book', async ({ maxPrice, owners }) => {
    await fc.assert(
      fc.property(commandLog(maxPrice), (log) => {
        const engine = new MatchingEngine();
        const reference = new ReferenceMatcher();

        for (const command of log) {
          // As if the orders belonged to a few owners who must not trade alone.
          const mayTradeWith = (makerOrderId: number) =>
            owners === 0 || makerOrderId % owners !== command.orderId % owners;
          expect(withoutMessages(engine.submit(command, mayTradeWith))).toEqual(
            withoutMessages(reference.submit(command, mayTradeWith)),
          );
          const expected = reference.snapshot();
          expect(engine.snapshot()).toEqual(expected);
          expect(engine.depth()).toEqual({
            bids: aggregate(expected.bids),
            asks: aggregate(expected.asks),
          });
        }
      }),
      { numRuns: 1_000 },
    );
  });
});
