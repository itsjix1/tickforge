/**
 * Runs a task soon after it is requested, but leaves a minimum gap between two
 * runs. Requests during the gap are combined into one run at its end.
 */
export class PacedTask {
  readonly #run: () => void;
  readonly #gapMs: (lastDurationMs: number) => number;
  #nextStart = 0;
  #immediate: NodeJS.Immediate | null = null;
  #timer: NodeJS.Timeout | null = null;

  constructor(run: () => void, gapMs: (lastDurationMs: number) => number) {
    this.#run = run;
    this.#gapMs = gapMs;
  }

  request(): void {
    if (this.#immediate !== null || this.#timer !== null) {
      return;
    }
    const wait = this.#nextStart - performance.now();
    if (wait <= 0) {
      this.#immediate = setImmediate(() => {
        this.runNow();
      });
    } else {
      this.#timer = setTimeout(() => {
        this.runNow();
      }, wait);
    }
  }

  /** Runs without waiting. A pending request is covered by this run. */
  runNow(): void {
    this.cancel();
    const start = performance.now();
    this.#run();
    const end = performance.now();
    this.#nextStart = end + this.#gapMs(end - start);
  }

  cancel(): void {
    if (this.#immediate !== null) {
      clearImmediate(this.#immediate);
      this.#immediate = null;
    }
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }
}
