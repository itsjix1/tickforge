import {
  CANDLE_INTERVALS,
  type Candle,
  type CandleInterval,
  type Trade,
} from '@tickforge/protocol';

/** Candles kept per interval. For one minute that is about a week. */
export const MAX_CANDLES = 10_000;

/**
 * Candles of one interval, built only from trades and the times recorded with
 * them, so that a replay of the log gives the same candles.
 *
 * The server clock may be set back between two trades. Such a trade is counted
 * in the current candle, because finished candles never change.
 */
export class CandleSeries {
  readonly #durationMs: number;
  readonly #candles: Candle[] = [];

  constructor(interval: CandleInterval) {
    this.#durationMs = CANDLE_INTERVALS[interval];
  }

  add({ price, quantity, timestamp }: Trade): void {
    const openTime = timestamp - (timestamp % this.#durationMs);
    const current = this.#candles.at(-1);
    if (current !== undefined && openTime <= current.openTime) {
      // Candles are replaced and not modified, so readers can keep them.
      this.#candles[this.#candles.length - 1] = {
        openTime: current.openTime,
        open: current.open,
        high: Math.max(current.high, price),
        low: Math.min(current.low, price),
        close: price,
        volume: current.volume + quantity,
        tradeCount: current.tradeCount + 1,
      };
      return;
    }
    this.#candles.push({
      openTime,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: quantity,
      tradeCount: 1,
    });
    // Trimmed in bulk, so that the cost per candle stays constant.
    if (this.#candles.length >= 2 * MAX_CANDLES) {
      this.#candles.splice(0, this.#candles.length - MAX_CANDLES);
    }
  }

  /** The latest candles that opened before `before`, oldest first. */
  latest(limit: number, before = Number.POSITIVE_INFINITY): Candle[] {
    const end = this.#candles.findLastIndex((candle) => candle.openTime < before) + 1;
    const oldestKept = Math.max(0, this.#candles.length - MAX_CANDLES);
    return this.#candles.slice(Math.max(oldestKept, end - limit), Math.max(oldestKept, end));
  }
}
