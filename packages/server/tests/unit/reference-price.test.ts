import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { REFERENCE_VOLUME, ReferencePrice } from '../../src/reference-price.ts';

const after = (...trades: (readonly [price: number, quantity: number])[]) => {
  const reference = new ReferencePrice();
  for (const [price, quantity] of trades) {
    reference.add(price, quantity);
  }
  return reference.price;
};

describe('reference price', () => {
  it('starts with the first trade', () => {
    expect(after()).toBeNull();
    expect(after([100, 1])).toBe(100);
  });

  it('is not moved by a single small trade at any price', () => {
    const usual = Array.from({ length: 50 }, (_, index) => [100 + (index % 5), 100] as const);
    const before = after(...usual);
    expect(before).toBe(102);
    for (const price of [1, 1_000_000_000]) {
      expect(Math.abs((after(...usual, [price, 20]) ?? 0) - 102)).toBeLessThanOrEqual(1);
      expect(after([100, 1], [price, REFERENCE_VOLUME / 2 - 1])).toBe(100);
    }
  });

  it('follows the market once most of the volume has moved', () => {
    expect(after([100, 1], [200, REFERENCE_VOLUME / 2 + 1])).toBe(200);
    expect(after([100, 1], [50, REFERENCE_VOLUME / 2 + 1])).toBe(50);
    expect(after([100, 1], [200, 500_000_000])).toBe(200);
  });

  it('equals the median of a plain list of the last units', async () => {
    const trade = fc.tuple(
      fc.integer({ min: 1, max: 30 }),
      fc.oneof(fc.integer({ min: 1, max: 900 }), fc.integer({ min: 4_000, max: 7_000 })),
    );
    await fc.assert(
      fc.property(fc.array(trade, { minLength: 1, maxLength: 30 }), (trades) => {
        const reference = new ReferencePrice();
        let units: number[] = Array.from({ length: REFERENCE_VOLUME }, () => trades[0]?.[0] ?? 0);
        trades.forEach(([price, quantity], index) => {
          reference.add(price, quantity);
          if (index > 0) {
            const added = Array.from({ length: quantity }, () => price);
            units = [...units, ...added].slice(-REFERENCE_VOLUME);
          }
          const sorted = Uint32Array.from(units).sort();
          expect(reference.price).toBe(sorted[REFERENCE_VOLUME / 2 - 1]);
        });
      }),
      { numRuns: 60 },
    );
  });

  it('stays exact over far more trades than fit into the window', () => {
    const reference = new ReferencePrice();
    for (let index = 0; index < 50_000; index += 1) {
      reference.add(1 + (index % 7), 1);
    }
    expect(reference.price).toBe(4);
  });
});
