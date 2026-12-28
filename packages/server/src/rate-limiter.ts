/**
 * Allows `limit` uses per window for each key. The allowance grows back evenly,
 * so after a pause a whole window's uses may come at once. A limit of zero
 * switches the limiter off.
 *
 * For each key it stores only the time at which the allowance is complete again.
 * Later than one window from now means that nothing is left.
 */
export class RateLimiter {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #now: () => number;
  /** In the order of the last use, so that old entries are at the front. */
  readonly #completeAt = new Map<string | number, number>();

  constructor(limit: number, windowMs: number, now: () => number = () => performance.now()) {
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#now = now;
  }

  /** Number of keys in memory. Keys without recent use are forgotten. */
  get size(): number {
    return this.#completeAt.size;
  }

  /** Returns zero and counts the use, or the milliseconds until one is allowed. */
  take(key: string | number): number {
    const waitMs = this.check(key);
    if (waitMs === 0 && this.#limit > 0) {
      const now = this.#now();
      const start = Math.max(now, this.#completeAt.get(key) ?? 0);
      this.#completeAt.delete(key);
      this.#completeAt.set(key, start + this.#windowMs / this.#limit);
      this.#forgetComplete(now);
    }
    return waitMs;
  }

  /** Like `take`, but without counting. */
  check(key: string | number): number {
    if (this.#limit === 0) {
      return 0;
    }
    const next = (this.#completeAt.get(key) ?? 0) + this.#windowMs / this.#limit;
    // The tolerance absorbs rounding errors of adding up fractions.
    const waitMs = next - this.#windowMs - this.#now();
    return waitMs > 1e-3 ? waitMs : 0;
  }

  /** Each use removes up to two old entries, so the map cannot keep growing. */
  #forgetComplete(now: number): void {
    let remaining = 2;
    for (const [key, completeAt] of this.#completeAt) {
      if (completeAt > now || remaining === 0) {
        return;
      }
      this.#completeAt.delete(key);
      remaining -= 1;
    }
  }
}
