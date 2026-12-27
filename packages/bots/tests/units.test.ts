import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, it, onTestFinished } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { FairPrice } from '../src/fair-price.ts';
import { seededRandom } from '../src/random.ts';
import { RateLimiter } from '../src/rate-limiter.ts';
import { TokenStore } from '../src/token-store.ts';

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

it('keeps tokens per server in a file and does not quote a damaged one', () => {
  const root = join(import.meta.dirname, '../../../.data');
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, 'test-tokens-'));
  onTestFinished(() => {
    rmSync(directory, { recursive: true });
  });
  const file = join(directory, 'nested/tokens.json');
  const store = new TokenStore(file, 'http://a');
  expect(store.get('maker-1')).toBeNull();
  store.set('maker-1', 'secret');
  new TokenStore(file, 'http://b').set('maker-1', 'other');
  expect(new TokenStore(file, 'http://a').get('maker-1')).toBe('secret');
  expect(new TokenStore(file, 'http://b').get('maker-1')).toBe('other');

  writeFileSync(file, readFileSync(file, 'utf8').slice(0, -10));
  expect(() => new TokenStore(file, 'http://a')).toThrow(/is not valid JSON$/);
});

it('has a rate cap that cannot be switched off', () => {
  expect(loadConfig({})).toMatchObject({ maxCommandsPerSecond: 20, baseUrl: 'http://127.0.0.1:3000' });
  for (const value of ['0', '201', '-1', '1.5', 'NaN', 'Infinity', 'none']) {
    expect(() => loadConfig({ BOT_MAX_COMMANDS_PER_SECOND: value })).toThrow(/BOT_MAX_COMMANDS/);
  }
  expect(() => loadConfig({ TICKFORGE_URL: 'localhost' })).toThrow('TICKFORGE_URL');
});
