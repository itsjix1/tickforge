import * as fc from 'fast-check';
import type { Command } from '../../src/index.ts';

const side = fc.constantFrom('buy' as const, 'sell' as const);

/** Small quantities, so that orders are often filled completely. */
const quantity = fc.integer({ min: 1, max: 20 });

/** Picks an ID relative to the command's position in the log. */
const reference = fc.double({ min: 0, max: 1, noNaN: true });

type Draft = (position: number) => Command;

const freshId = (position: number) => position + 1;
const earlierId = (position: number, ratio: number) => 1 + Math.floor(ratio * position);

const limitDraft = (price: fc.Arbitrary<number>) =>
  fc.record({ side, price, quantity })
  .map((order): Draft => (position) => ({ type: 'limit', orderId: freshId(position), ...order }));

const iocDraft = (price: fc.Arbitrary<number>) =>
  fc.record({ side, price, quantity })
  .map((order): Draft => (position) => ({ type: 'ioc', orderId: freshId(position), ...order }));

const marketDraft = fc
  .record({ side, quantity })
  .map((order): Draft => (position) => ({ type: 'market', orderId: freshId(position), ...order }));

const cancelDraft = reference.map(
  (ratio): Draft =>
    (position) => ({ type: 'cancel', orderId: earlierId(position, ratio) }),
);

const staleIdDraft = fc
  .record({ side, price: fc.constant(5), quantity, ratio: reference })
  .map(({ ratio, ...order }): Draft => (position) => ({
    type: 'limit',
    orderId: earlierId(Math.max(0, position - 1), ratio),
    ...order,
  }));

const malformedDraft = fc
  .record({
    side,
    field: fc.constantFrom('orderId' as const, 'price' as const, 'quantity' as const),
    value: fc.constantFrom(0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY),
  })
  .map((bad): Draft => (position) => ({
    type: 'limit',
    orderId: freshId(position),
    side: bad.side,
    price: 5,
    quantity: 5,
    [bad.field]: bad.value,
  }));

/**
 * Random command logs mixing every order type, cancels and invalid input. A low
 * `maxPrice` gives long queues; a high one gives many price levels.
 */
export const commandLog = (maxPrice = 12) => {
  const price = fc.integer({ min: 1, max: maxPrice });
  return fc.array(
    fc.oneof(
      { weight: 10, arbitrary: limitDraft(price) },
      { weight: 3, arbitrary: iocDraft(price) },
      { weight: 2, arbitrary: marketDraft },
      { weight: 5, arbitrary: cancelDraft },
      { weight: 1, arbitrary: staleIdDraft },
      { weight: 1, arbitrary: malformedDraft },
    ),
    { maxLength: 150, size: 'max' },
  )
  .map((drafts) => drafts.map((draft, position) => draft(position)));
};
