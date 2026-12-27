import { gaussian, type Random } from './random.ts';

export const STEP_MS = 250;

/** Share of the distance to the mean that is lost per second. */
const REVERSION_PER_SECOND = 1 / 600;
/** Typical relative change in one second. Long-term spread is about 1%. */
const VOLATILITY = 0.0006;

const STEP_SECONDS = STEP_MS / 1_000;

/**
 * Simulated value of the asset: a random walk that is pulled back to its mean
 * (an Ornstein-Uhlenbeck process on the logarithm of the price). It uses no
 * real market data, and the same seed always gives the same path.
 */
export class FairPrice {
  readonly #mean: number;
  readonly #random: Random;
  #deviation: number;

  constructor(mean: number, random: Random, start = mean) {
    this.#mean = mean;
    this.#random = random;
    this.#deviation = Math.log(start / mean);
  }

  get value(): number {
    return this.#mean * Math.exp(this.#deviation);
  }

  /** Moves the price by `STEP_MS`. */
  step(): void {
    this.#deviation +=
      -REVERSION_PER_SECOND * STEP_SECONDS * this.#deviation +
      VOLATILITY * Math.sqrt(STEP_SECONDS) * gaussian(this.#random);
  }
}
