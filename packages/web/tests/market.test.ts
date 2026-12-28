import type { Candle } from '@tickforge/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Slice } from '../src/lib/slice.ts';
import { CandleHistory } from '../src/market/candle-history.ts';

const candle = (openTime: number, close = 1): Candle => ({
  openTime,
  open: 1,
  high: close,
  low: 1,
  close,
  volume: 1,
  tradeCount: 1,
});
const times = (history: CandleHistory) => history.candles.map((c) => c.openTime);

describe('Slice', () => {
  const frames: FrameRequestCallback[] = [];
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      frames.push(callback),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('publishes any number of changes once per frame', () => {
    const [first, second] = [new Slice(0), new Slice('a')];
    const onFirst = vi.fn();
    const onSecond = vi.fn();
    first.subscribe(onFirst);
    second.subscribe(onSecond);
    for (let value = 1; value <= 100; value += 1) {
      first.set(value);
    }
    expect([first.read(), first.latest]).toEqual([0, 100]);
    expect(frames).toHaveLength(1);
    frames.pop()?.(0);
    expect(first.read()).toBe(100);
    expect(onFirst).toHaveBeenCalledTimes(1);
    expect(onSecond).not.toHaveBeenCalled();

    // Setting the same value again concerns nobody.
    first.set(100);
    frames.pop()?.(0);
    expect(onFirst).toHaveBeenCalledTimes(1);
  });
});

describe('CandleHistory', () => {
  it('replaces the last candle, adds new ones and ignores older ones', () => {
    const history = new CandleHistory(() => Promise.resolve([]));
    expect(history.isReady).toBe(false);
    history.replace([candle(60), candle(120)]);
    history.update([candle(120, 5), candle(180), candle(60, 9)]);
    expect(history.isReady).toBe(true);
    expect(history.candles.map((c) => [c.openTime, c.close])).toEqual([
      [60, 1],
      [120, 5],
      [180, 1],
    ]);
  });

  it('puts older candles in front, one request at a time', async () => {
    const load = vi.fn(() => Promise.resolve([candle(0), candle(60)]));
    const history = new CandleHistory(load);
    await history.loadOlder();
    expect(load).not.toHaveBeenCalled();
    history.replace([candle(120)]);
    await Promise.all([history.loadOlder(), history.loadOlder()]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(120, 500);
    expect(times(history)).toEqual([0, 60, 120]);
    // The page was not full, so there is nothing older.
    await history.loadOlder();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('forgets everything for a new season, also a page that is on its way', async () => {
    let answer: (candles: Candle[]) => void = () => undefined;
    const history = new CandleHistory(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    history.replace([candle(120)]);
    const loading = history.loadOlder();
    history.clear();
    expect([history.isReady, history.candles]).toEqual([false, []]);
    // The new season can begin in the minute in which the old one ended.
    history.replace([candle(120, 9)]);
    answer([candle(60)]);
    await loading;
    expect(times(history)).toEqual([120]);
  });

  it('keeps old candles after a reconnect only if nothing is missing between', () => {
    const history = new CandleHistory(() => Promise.resolve([]));
    history.replace([candle(0), candle(60), candle(120)]);
    history.replace([candle(120, 7), candle(180)]);
    expect(times(history)).toEqual([0, 60, 120, 180]);
    history.replace([candle(600)]);
    expect(times(history)).toEqual([600]);
  });

  it('tries again after a failure and drops an answer that came too late', async () => {
    const load = vi
      .fn<() => Promise<Candle[]>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => {
        history.replace([candle(900)]);
        return Promise.resolve([candle(0)]);
      });
    const history = new CandleHistory(load);
    history.replace([candle(120)]);
    await history.loadOlder();
    expect(times(history)).toEqual([120]);
    await history.loadOlder();
    expect(times(history)).toEqual([900]);
  });
});
