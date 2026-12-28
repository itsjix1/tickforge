import type { Candle } from '@tickforge/client';

/** `reset` replaces everything, `update` changes or adds the candles at the end. */
export type CandleChange =
  | { readonly type: 'reset' }
  | { readonly type: 'update'; readonly candles: readonly Candle[] };

const PAGE = 500;

export type LoadCandles = (before: number, limit: number) => Promise<Candle[]>;

/** Candles of one interval: the live end from the stream and older ones on demand. */
export class CandleHistory {
  readonly #load: LoadCandles;
  readonly #listeners = new Set<(change: CandleChange) => void>();
  #candles: Candle[] = [];
  #isReady = false;
  #hasOlder = true;
  #isLoading = false;
  #epoch = 0;

  constructor(load: LoadCandles) {
    this.#load = load;
  }

  /** Oldest first. */
  get candles(): readonly Candle[] {
    return this.#candles;
  }

  /** False until the first snapshot arrived. */
  get isReady(): boolean {
    return this.#isReady;
  }

  subscribe(listener: (change: CandleChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Keeps older candles only if the snapshot continues them without a gap. */
  replace(candles: readonly Candle[]): void {
    const first = candles[0];
    const last = this.#candles.at(-1);
    const isContinued =
      first !== undefined && last !== undefined && first.openTime <= last.openTime;
    const kept = isContinued ? this.#candles.filter((c) => c.openTime < first.openTime) : [];
    if (!isContinued) {
      this.#hasOlder = true;
    }
    this.#candles = [...kept, ...candles];
    this.#isReady = true;
    this.#emit({ type: 'reset' });
  }

  /** Forgets everything, because the market started again. */
  clear(): void {
    this.#epoch += 1;
    this.#candles = [];
    this.#isReady = false;
    this.#hasOlder = true;
    this.#emit({ type: 'reset' });
  }

  update(changes: readonly Candle[]): void {
    for (const candle of changes) {
      const last = this.#candles.at(-1);
      if (last?.openTime === candle.openTime) {
        this.#candles[this.#candles.length - 1] = candle;
      } else if (last === undefined || candle.openTime > last.openTime) {
        this.#candles.push(candle);
      }
    }
    this.#emit({ type: 'update', candles: changes });
  }

  /** Can be called often. A failure is tried again with the next call. */
  async loadOlder(): Promise<void> {
    const first = this.#candles[0];
    if (this.#isLoading || !this.#hasOlder || first === undefined) {
      return;
    }
    this.#isLoading = true;
    const epoch = this.#epoch;
    try {
      const older = await this.#load(first.openTime, PAGE);
      // A snapshot may have replaced everything in the meantime.
      if (epoch === this.#epoch && this.#candles[0]?.openTime === first.openTime) {
        this.#hasOlder = older.length === PAGE;
        if (older.length > 0) {
          this.#candles = [...older, ...this.#candles];
          this.#emit({ type: 'reset' });
        }
      }
    } catch {
      // The chart still shows what it has.
    } finally {
      this.#isLoading = false;
    }
  }

  #emit(change: CandleChange): void {
    for (const listener of this.#listeners) {
      listener(change);
    }
  }
}
