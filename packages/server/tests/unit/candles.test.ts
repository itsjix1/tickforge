import { CANDLE_INTERVALS, type Candle, type Trade } from '@tickforge/protocol';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CandleSeries, MAX_CANDLES } from '../../src/candles.ts';

const MINUTE = CANDLE_INTERVALS['1m'];

const trade = (timestamp: number, price: number, quantity = 1): Trade => ({
  tradeId: 1,
  price,
  quantity,
  takerSide: 'buy',
  timestamp,
});

describe('CandleSeries', () => {
  it('starts a candle at the exact boundary and skips empty periods', () => {
    const series = new CandleSeries('1m');
    series.add(trade(0, 10));
    series.add(trade(MINUTE - 1, 7, 2));
    series.add(trade(MINUTE - 1, 9));
    series.add(trade(MINUTE, 20));
    series.add(trade(5 * MINUTE + 3, 30));

    expect(series.latest(10)).toEqual([
      { openTime: 0, open: 10, high: 10, low: 7, close: 9, volume: 4, tradeCount: 3 },
      { openTime: MINUTE, open: 20, high: 20, low: 20, close: 20, volume: 1, tradeCount: 1 },
      { openTime: 5 * MINUTE, open: 30, high: 30, low: 30, close: 30, volume: 1, tradeCount: 1 },
    ]);
  });

  it('never reopens a finished candle when the clock was set back', () => {
    const series = new CandleSeries('1m');
    series.add(trade(0, 10));
    series.add(trade(3 * MINUTE, 20));
    series.add(trade(MINUTE, 5));
    expect(series.latest(10)).toMatchObject([
      { openTime: 0, close: 10 },
      { openTime: 3 * MINUTE, low: 5, close: 5, tradeCount: 2 },
    ]);
  });

  it('matches a simple grouping of the trades for ordered times', async () => {
    const trades = fc.array(
      fc.record({
        gap: fc.integer({ min: 0, max: 400_000 }),
        price: fc.integer({ min: 1, max: 100 }),
        quantity: fc.integer({ min: 1, max: 50 }),
      }),
      { maxLength: 60 },
    );
    await fc.assert(
      fc.property(trades, fc.constantFrom('1m', '5m', '15m'), (steps, interval) => {
        let time = 1_700_000_000_123;
        const list = steps.map(({ gap, price, quantity }) => {
          time += gap;
          return trade(time, price, quantity);
        });
        const series = new CandleSeries(interval);
        for (const item of list) {
          series.add(item);
        }
        const groups = Map.groupBy(
          list,
          ({ timestamp }) =>
            Math.floor(timestamp / CANDLE_INTERVALS[interval]) * CANDLE_INTERVALS[interval],
        );
        const expected = Array.from(groups, ([openTime, group]): Candle => {
          const prices = group.map((item) => item.price);
          return {
            openTime,
            open: prices[0] ?? 0,
            high: Math.max(...prices),
            low: Math.min(...prices),
            close: prices.at(-1) ?? 0,
            volume: group.reduce((total, item) => total + item.quantity, 0),
            tradeCount: group.length,
          };
        });
        expect(series.latest(1_000)).toEqual(expected);
      }),
    );
  });

  it('pages backwards through a bounded history', () => {
    const series = new CandleSeries('1m');
    const total = 2 * MAX_CANDLES + 500;
    for (let i = 0; i < total; i += 1) {
      series.add(trade(i * MINUTE, 1));
    }
    const times = (limit: number, before?: number) =>
      series.latest(limit, before).map((candle) => candle.openTime / MINUTE);

    expect(times(2)).toEqual([total - 2, total - 1]);
    expect(times(2, (total - 2) * MINUTE)).toEqual([total - 4, total - 3]);
    const all = times(Number.POSITIVE_INFINITY);
    expect([all.length, all[0]]).toEqual([MAX_CANDLES, total - MAX_CANDLES]);
    expect(times(5, 0)).toEqual([]);
  });
});
