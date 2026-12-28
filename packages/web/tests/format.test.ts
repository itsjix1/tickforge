import { describe, expect, it } from 'vitest';
import {
  formatQuantity,
  formatReturn,
  formatSignedTicks,
  formatTicks,
  formatTime,
  ticksToInput,
} from '../src/lib/format.ts';

describe('formatTicks', () => {
  it.each([
    [10_080, '100.80'],
    [0, '0.00'],
    [5, '0.05'],
    [99, '0.99'],
    [100, '1.00'],
    [100_000, '1,000.00'],
    [100_000_000, '1,000,000.00'],
    [-1, '\u22120.01'],
    [-123_456, '\u22121,234.56'],
  ])('shows %i as %s', (ticks, text) => {
    expect(formatTicks(ticks)).toBe(text);
  });

  it('keeps every digit where floating point division would not', () => {
    expect(formatTicks(Number.MAX_SAFE_INTEGER)).toBe('90,071,992,547,409.91');
    expect(formatTicks(9_007_199_254_740_993_001n)).toBe('90,071,992,547,409,930.01');
  });
});

it('shows gains and losses with a sign, and zero without', () => {
  expect(formatSignedTicks(150)).toBe('+1.50');
  expect(formatSignedTicks(-150n)).toBe('\u22121.50');
  expect(formatSignedTicks(0n)).toBe('0.00');
  expect(formatReturn(125)).toBe('+1.25%');
  expect(formatReturn(-7)).toBe('\u22120.07%');
});

it('shows quantities, input values and times', () => {
  expect(formatQuantity(1_234_567)).toBe('1,234,567');
  expect(formatQuantity(-1_000n)).toBe('\u22121,000');
  expect(ticksToInput(123_456_789)).toBe('1234567.89');
  expect(formatTime(new Date(2026, 0, 2, 3, 4, 5).getTime())).toBe('03:04:05');
});
