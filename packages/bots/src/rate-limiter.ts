import { setTimeout as sleep } from 'node:timers/promises';

const WINDOW_MS = 1_000;

export interface Clock {
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<unknown>;
}

const systemClock: Clock = {
  now: () => performance.now(),
  sleep: (ms, signal) => sleep(ms, undefined, { signal }),
};

/**
 * Allows at most `limit` starts in any period of one second, in the order of
 * the requests. All bots share one limiter.
 */
export class RateLimiter {
  readonly #limit: number;
  readonly #clock: Clock;
  /** Times of the latest starts, oldest first, at most `limit`. */
  readonly #starts: number[] = [];
  #lastTurn: Promise<unknown> = Promise.resolve();

  constructor(limit: number, clock = systemClock) {
    this.#limit = limit;
    this.#clock = clock;
  }

  /** Resolves when the caller may start. Rejects if `signal` is aborted. */
  take(signal: AbortSignal): Promise<void> {
    const turn = this.#lastTurn.then(() => this.#waitForSlot(signal));
    this.#lastTurn = turn.catch(() => undefined);
    return turn;
  }

  async #waitForSlot(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.#starts.length >= this.#limit) {
      const freeAt = (this.#starts[0] ?? 0) + WINDOW_MS;
      // Timers can fire slightly early, so the time is checked again.
      for (let now = this.#clock.now(); now < freeAt; now = this.#clock.now()) {
        await this.#clock.sleep(Math.ceil(freeAt - now), signal);
      }
      this.#starts.shift();
    }
    this.#starts.push(this.#clock.now());
  }
}
