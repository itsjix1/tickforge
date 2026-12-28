/** Units of recent trading that decide the reference price. */
export const REFERENCE_VOLUME = 5_000;

/**
 * The price at which the server values assets: the median price of the last
 * `REFERENCE_VOLUME` units traded, each unit counted once.
 *
 * Unlike the last trade price, one small trade cannot set it. To move it out of
 * the range of recent prices, somebody has to trade more than half of the volume
 * at other prices, against orders that are really in the book.
 *
 * The window counts units, not time. Otherwise a single trade after a quiet
 * period would be alone in it. Before enough units were traded, the rest of the
 * window counts as traded at the first price.
 */
export class ReferencePrice {
  /** Oldest first. The first `#start` entries have left the window. */
  #trades: { readonly price: number; quantity: number }[] = [];
  #start = 0;
  readonly #volumes = new Map<number, number>();
  #median: number | null = null;
  #isCurrent = true;

  /** `null` before the first trade. */
  get price(): number | null {
    if (!this.#isCurrent) {
      this.#median = this.#findMedian();
      this.#isCurrent = true;
    }
    return this.#median;
  }

  add(price: number, quantity: number): void {
    this.#isCurrent = false;
    if (this.#trades.length === 0) {
      this.#push(price, REFERENCE_VOLUME);
      return;
    }
    const added = Math.min(quantity, REFERENCE_VOLUME);
    this.#push(price, added);
    this.#drop(added);
  }

  #push(price: number, quantity: number): void {
    this.#trades.push({ price, quantity });
    this.#volumes.set(price, (this.#volumes.get(price) ?? 0) + quantity);
  }

  /** Removes the oldest units, so that the window keeps its size. */
  #drop(quantity: number): void {
    let excess = quantity;
    while (excess > 0) {
      const oldest = this.#trades[this.#start];
      if (oldest === undefined) {
        throw new Error('Invariant violated: the window is smaller than its contents');
      }
      const dropped = Math.min(excess, oldest.quantity);
      const left = (this.#volumes.get(oldest.price) ?? 0) - dropped;
      if (left === 0) {
        this.#volumes.delete(oldest.price);
      } else {
        this.#volumes.set(oldest.price, left);
      }
      oldest.quantity -= dropped;
      excess -= dropped;
      if (oldest.quantity === 0) {
        this.#start += 1;
      }
    }
    // Trimmed in bulk, so that the cost per trade stays constant.
    if (this.#start > 1_000 && 2 * this.#start > this.#trades.length) {
      this.#trades = this.#trades.slice(this.#start);
      this.#start = 0;
    }
  }

  #findMedian(): number | null {
    let below = 0;
    for (const [price, quantity] of [...this.#volumes].sort(([a], [b]) => a - b)) {
      below += quantity;
      if (2 * below >= REFERENCE_VOLUME) {
        return price;
      }
    }
    return null;
  }
}
