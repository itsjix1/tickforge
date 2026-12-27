import { describe, expect, it } from 'vitest';
import { MatchingEngine, MAX_PRICE, MAX_QUANTITY, type Command } from '../../src/index.ts';
import { cancel, engineWith, ioc, limit, market } from '../support/commands.ts';

const order = { type: 'limit', orderId: 9, side: 'buy', price: 100, quantity: 5 };
const notPositiveIntegers = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '5', 5n, null];

describe('validation', () => {
  it.each([
    ...[null, undefined, 'limit', 7, [], {}, { ...order, type: 'stop' }].map((input) => ({
      input,
      code: 'INVALID_COMMAND',
    })),
    ...[...notPositiveIntegers, undefined, 2 ** 53].flatMap((orderId) => [
      { input: { ...order, orderId }, code: 'INVALID_ORDER_ID' },
      { input: { type: 'cancel', orderId }, code: 'INVALID_ORDER_ID' },
    ]),
    ...['BUY', '', null, undefined].map((side) => ({
      input: { ...order, side },
      code: 'INVALID_SIDE',
    })),
    ...[...notPositiveIntegers, undefined, MAX_PRICE + 1].flatMap((price) => [
      { input: { ...order, price }, code: 'INVALID_PRICE' },
      { input: { ...order, type: 'ioc', price }, code: 'INVALID_PRICE' },
    ]),
    ...[...notPositiveIntegers, undefined, MAX_QUANTITY + 1].flatMap((quantity) => [
      { input: { ...order, quantity }, code: 'INVALID_QUANTITY' },
      { input: { ...order, type: 'ioc', quantity }, code: 'INVALID_QUANTITY' },
      { input: { ...order, type: 'market', quantity }, code: 'INVALID_QUANTITY' },
    ]),
  ])('rejects $input with $code', ({ input, code }) => {
    const engine = engineWith(limit(1, 'buy', 90, 1), limit(2, 'sell', 95, 1));
    const before = engine.snapshot();

    const events = engine.submit(input as Command);

    expect(events).toMatchObject([{ type: 'rejected', sequence: 5, error: { code } }]);
    expect(engine.snapshot()).toEqual({ ...before, lastSequence: 5 });
  });

  it('echoes the order ID only when it is valid', () => {
    const engine = new MatchingEngine();

    expect(engine.submit(limit(7, 'buy', 0, 1))).toMatchObject([{ orderId: 7 }]);
    expect(engine.submit(limit(-7, 'buy', 1, 1))).toMatchObject([{ orderId: null }]);
  });

  it('accepts the largest price, quantity and order ID', () => {
    const engine = new MatchingEngine();

    engine.submit(limit(1, 'sell', MAX_PRICE, MAX_QUANTITY));
    const events = engine.submit(
      limit(Number.MAX_SAFE_INTEGER, 'buy', MAX_PRICE, MAX_QUANTITY),
    );

    expect(events.at(-1)).toMatchObject({ type: 'trade', quantity: MAX_QUANTITY });
  });
});

describe('order IDs', () => {
  it.each([limit(5, 'buy', 1, 1), ioc(5, 'buy', 1, 1), market(4, 'buy', 1)])(
    'rejects a repeated or lower ID: $type $orderId',
    (command) => {
      const engine = engineWith(limit(5, 'buy', 100, 1), cancel(5));

      expect(engine.submit(command)).toMatchObject([
        { type: 'rejected', error: { code: 'ORDER_ID_NOT_INCREASING' } },
      ]);
    },
  );

  it('allows gaps and does not consume the ID of a rejected order', () => {
    const engine = engineWith(limit(10, 'buy', 0, 1));

    expect(engine.submit(limit(10, 'buy', 1, 1))[0]).toMatchObject({ type: 'accepted' });
  });
});
