import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { botToken } from '../src/bot-token.ts';
import { loadConfig } from '../src/config.ts';
import { FairPrice } from '../src/fair-price.ts';
import { seededRandom } from '../src/random.ts';
import { RateLimiter } from '../src/rate-limiter.ts';

const never = new AbortController().signal;

describe('RateLimiter', () => {
  it('never starts more than the limit in any second', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 8 }),
        fc.array(fc.integer({ min: 0, max: 700 }), { minLength: 1, maxLength: 60 }),
        async (limit, gaps) => {
          let now = 0;
          // Timers of this clock fire up to one millisecond early.
          const clock = {
            now: () => now,
            sleep: (ms: number) => {
              now += Math.max(0.25, ms - 0.75);
              return Promise.resolve();
            },
          };
          const limiter = new RateLimiter(limit, clock);
          const starts: number[] = [];
          for (const gap of gaps) {
            now += gap;
            await limiter.take(never);
            starts.push(now);
          }
          starts.forEach((start, index) => {
            const later = starts[index + limit];
            expect(later === undefined || later - start >= 1_000).toBe(true);
          });
        },
      ),
    );
  });

  it('waits in real time by default', async () => {
    const limiter = new RateLimiter(3);
    const start = performance.now();
    for (let count = 0; count < 7; count += 1) {
      await limiter.take(never);
    }
    // A slow machine can only take longer.
    expect(performance.now() - start).toBeGreaterThanOrEqual(2_000);
  });

  it('serves requests in order and continues after an aborted one', async () => {
    const limiter = new RateLimiter(2);
    const order: string[] = [];
    const abort = new AbortController();
    const requests = [
      limiter.take(never).then(() => order.push('a')),
      limiter.take(never).then(() => order.push('b')),
      expect(limiter.take(abort.signal)).rejects.toThrow('abort'),
      limiter.take(never).then(() => order.push('d')),
    ];
    setTimeout(() => {
      abort.abort();
    }, 20);
    await Promise.all(requests);
    expect(order).toEqual(['a', 'b', 'd']);
  });
});

describe('FairPrice', () => {
  const path = (seed: number, steps: number, start?: number) => {
    const price = new FairPrice(10_000, seededRandom(seed), start);
    return Array.from({ length: steps }, () => {
      price.step();
      return price.value;
    });
  };

  it('depends only on the seed', () => {
    expect(path(7, 500)).toEqual(path(7, 500));
    expect(path(7, 500)).not.toEqual(path(8, 500));
  });

  it('moves, but returns to its mean', () => {
    const values = path(1, 200_000, 11_000);
    const settled = values.slice(20_000);
    const mean = settled.reduce((sum, value) => sum + value, 0) / settled.length;
    expect(Math.abs(mean - 10_000)).toBeLessThan(150);
    const highest = settled.reduce((a, b) => Math.max(a, b));
    const lowest = settled.reduce((a, b) => Math.min(a, b));
    expect(highest).toBeGreaterThan(10_100);
    expect(highest).toBeLessThan(11_500);
    expect(lowest).toBeLessThan(9_900);
    expect(lowest).toBeGreaterThan(8_500);
  });
});

const SECRET = 'not-a-real-secret-only-for-tests-0123456789';

describe('botToken', () => {
  it('is always the same for a secret and a name, and different otherwise', () => {
    const token = botToken(SECRET, 'maker-1');
    // Fixed, because another result would cost every bot its account.
    expect(token).toBe('tf_npKOU6WurHGmCdO1eTbXnzR2FBgiyrNKzthn2WGX72A');
    expect(botToken(SECRET, 'maker-2')).not.toBe(token);
    expect(botToken(`${SECRET}x`, 'maker-1')).not.toBe(token);
    expect(token).toMatch(/^tf_[\w-]{43}$/);
  });

  it('needs a secret that nobody can guess, and does not repeat a bad one', () => {
    for (const secret of [undefined, '', 'hunter2-hunter2']) {
      expect(() => loadConfig({ BOT_SECRET: secret })).toThrow('BOT_SECRET');
      expect(() => loadConfig({ BOT_SECRET: secret })).not.toThrow('hunter2');
    }
  });
});

it('has a rate cap that cannot be switched off', () => {
  expect(loadConfig({ BOT_SECRET: SECRET })).toMatchObject({ maxCommandsPerSecond: 20, baseUrl: 'http://127.0.0.1:3000' });
  for (const value of ['0', '201', '-1', '1.5', 'NaN', 'Infinity', 'none']) {
    expect(() => loadConfig({ BOT_SECRET: SECRET, BOT_MAX_COMMANDS_PER_SECOND: value })).toThrow(/BOT_MAX_COMMANDS/);
  }
  expect(() => loadConfig({ TICKFORGE_URL: 'localhost' })).toThrow('TICKFORGE_URL');
});
