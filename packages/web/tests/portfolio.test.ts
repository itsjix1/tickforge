import { performanceOf } from '@tickforge/client';
import { describe, expect, it } from 'vitest';

const balance = (cash: number, asset: number, reservedCash = 0, reservedAsset = 0) => ({
  cash: { available: cash, reserved: reservedCash },
  asset: { available: asset, reserved: reservedAsset },
});
const opening = { cash: 1_000, asset: 10, referencePrice: 100 };

describe('performanceOf', () => {
  it('compares the total value with the opening value', () => {
    expect(performanceOf(balance(1_000, 10), opening, 100)).toEqual({
      value: 2_000n,
      openingValue: 2_000n,
      profit: 0n,
      returnBps: 0,
    });
    expect(performanceOf(balance(500, 15), opening, 120)).toMatchObject({
      value: 2_300n,
      profit: 300n,
      returnBps: 1_500,
    });
    expect(performanceOf(balance(1_000, 10), opening, 90)).toMatchObject({
      profit: -100n,
      returnBps: -500,
    });
  });

  it('counts reserved amounts, so placing an order is neither profit nor loss', () => {
    expect(performanceOf(balance(400, 3, 600, 7), opening, 100)?.profit).toBe(0n);
  });

  it('rounds the return towards zero on both sides', () => {
    expect(performanceOf(balance(30_001, 0), { ...opening, cash: 30_000, asset: 0 }, 1)?.returnBps).toBe(0);
    expect(performanceOf(balance(29_998, 0), { ...opening, cash: 30_000, asset: 0 }, 1)?.returnBps).toBe(0);
  });

  it('stays exact beyond the safe integer range', () => {
    const most = Number.MAX_SAFE_INTEGER;
    const result = performanceOf(balance(most, most), { cash: most, asset: most, referencePrice: 1 }, 1_000_000_000);
    expect(result?.value).toBe(BigInt(most) + BigInt(most) * 1_000_000_000n);
  });

  it('has no result without a price or an opening value', () => {
    expect(performanceOf(balance(1, 1), opening, null)).toBeNull();
    expect(performanceOf(balance(1, 1), { ...opening, referencePrice: null }, 5)).toBeNull();
    expect(performanceOf(balance(1, 1), { cash: 0, asset: 0, referencePrice: 5 }, 5)).toBeNull();
  });
});
