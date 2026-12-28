import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../../src/rate-limiter.ts';

function setup(limit: number, windowMs: number) {
  const clock = { now: 5_000 };
  return { clock, limiter: new RateLimiter(limit, windowMs, () => clock.now) };
}

describe('RateLimiter', () => {
  it('allows the limit at once, then one use at a time', () => {
    const { clock, limiter } = setup(3, 60_000);
    expect([1, 2, 3].map(() => limiter.take('a'))).toEqual([0, 0, 0]);
    expect(limiter.take('a')).toBe(20_000);
    clock.now += 19_000;
    expect(limiter.take('a')).toBe(1_000);
    clock.now += 1_000;
    expect(limiter.take('a')).toBe(0);
    expect(limiter.take('a')).toBe(20_000);
    clock.now += 600_000;
    expect([1, 2, 3].map(() => limiter.take('a'))).toEqual([0, 0, 0]);
    expect(limiter.take('a')).toBeGreaterThan(0);
  });

  it('counts each key alone', () => {
    const { limiter } = setup(1, 1_000);
    expect([limiter.take('a'), limiter.take('b'), limiter.take(7)]).toEqual([0, 0, 0]);
    expect(limiter.take('a')).toBe(1_000);
  });

  it('does not count checks and refused uses', () => {
    const { limiter } = setup(1, 1_000);
    expect([limiter.check('a'), limiter.check('a'), limiter.take('a')]).toEqual([0, 0, 0]);
    expect([1, 2, 3].map(() => limiter.take('a'))).toEqual([1_000, 1_000, 1_000]);
  });

  it('is switched off by a limit of zero', () => {
    const { limiter } = setup(0, 1_000);
    expect(Array.from({ length: 100 }, () => limiter.take('a')).every((wait) => wait === 0)).toBe(true);
    expect(limiter.size).toBe(0);
  });

  it('forgets keys that are not used any more', () => {
    const { clock, limiter } = setup(2, 1_000);
    for (let index = 0; index < 10_000; index += 1) {
      limiter.take(index);
      clock.now += 1;
    }
    expect(limiter.size).toBeLessThan(1_100);
  });

  it('never allows more than the limit plus what grew back, and waits are exact', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 70 }),
        fc.array(fc.integer({ min: 0, max: 400 }), { maxLength: 200 }),
        (limit, pauses) => {
          const { clock, limiter } = setup(limit, 1_000);
          const start = clock.now;
          let allowed = 0;
          for (const pause of pauses) {
            clock.now += pause;
            const waitMs = limiter.take('a');
            if (waitMs === 0) {
              allowed += 1;
            } else {
              clock.now += waitMs;
              expect(limiter.check('a')).toBe(0);
            }
            const grown = ((clock.now - start) * limit) / 1_000;
            expect(allowed).toBeLessThanOrEqual(limit + grown + 0.01);
          }
        },
      ),
    );
  });
});
