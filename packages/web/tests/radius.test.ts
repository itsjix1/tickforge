import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/styles/radius.css', import.meta.url), 'utf8');
const formula = /--concentric: calc\(([^;]+)\);/.exec(css)?.[1] ?? expect.fail('No formula');

/** Calculates the formula of the style sheet itself, not a copy of it. */
function innerRadius(outer: number, inset: number, own: number): number {
  const values: Record<string, number> = { outer, inset, own };
  const script = formula.replace(/var\(--(\w+)\)/g, (_, name: string) => `(${values[name]})`);
  return runInNewContext(script, {
    max: Math.max,
    clamp: (low: number, value: number, high: number) => Math.max(low, Math.min(value, high)),
  }) as number;
}

/** The rule as it was specified, one case after the other. */
function specified(outer: number, inset: number, own: number): number {
  if (inset <= outer / 2) {
    return outer - inset;
  }
  if (inset <= 1.25 * outer) {
    return outer / 2;
  }
  if (inset < 2 * outer) {
    return outer / 2 + ((own - outer / 2) * (inset - 1.25 * outer)) / (0.75 * outer);
  }
  return own;
}

describe('concentric radius', () => {
  it.each([
    { outer: 12, inset: 1 + 4, own: 10, inner: 7, when: 'close to the edge' },
    { outer: 12, inset: 0, own: 10, inner: 12, when: 'on the edge' },
    { outer: 12, inset: 6, own: 10, inner: 6, when: 'at half the radius' },
    { outer: 12, inset: 10, own: 10, inner: 6, when: 'between the first two limits' },
    { outer: 12, inset: 15, own: 10, inner: 6, when: 'at 1.25 times the radius' },
    { outer: 12, inset: 19.5, own: 10, inner: 8, when: 'halfway to the own radius' },
    { outer: 12, inset: 24, own: 10, inner: 10, when: 'at twice the radius' },
    { outer: 12, inset: 500, own: 10, inner: 10, when: 'far away' },
    { outer: 20, inset: 32.5, own: 4, inner: 7, when: 'with a smaller own radius' },
  ])('gives $inner $when', ({ outer, inset, own, inner }) => {
    expect(innerRadius(outer, inset, own)).toBeCloseTo(inner, 10);
  });

  it('follows the specified rule everywhere and never jumps', async () => {
    const size = (max: number) => fc.double({ min: 0, max, noNaN: true });
    await fc.assert(
      fc.property(size(40), size(100), size(40), (extra, inset, own) => {
        const outer = 1 + extra;
        const inner = innerRadius(outer, inset, own);
        expect(inner).toBeCloseTo(specified(outer, inset, own), 6);
        expect(Math.abs(innerRadius(outer, inset + 1e-4, own) - inner)).toBeLessThan(0.02);
      }),
    );
  });

  it('is the only source of radii apart from pills and circles', () => {
    for (const file of ['base', 'layout', 'components']) {
      const text = readFileSync(new URL(`../src/styles/${file}.css`, import.meta.url), 'utf8');
      const values = [...text.matchAll(/border[\w-]*-radius:\s*([^;]+);/g)].map((match) => match[1]);
      expect(values.filter((value) => value !== '999px' && value !== '50%'), file).toEqual([]);
    }
  });
});
