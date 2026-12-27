import type { Book, PriceLevel } from '@tickforge/protocol';

/** Local copy of the published order book, best price first on both sides. */
export class OrderBook implements Book {
  #bidLevels = new Map<number, PriceLevel>();
  #askLevels = new Map<number, PriceLevel>();
  #bids: readonly PriceLevel[] | null = null;
  #asks: readonly PriceLevel[] | null = null;

  /** Sorted when read, so that several updates in a row stay cheap. */
  get bids(): readonly PriceLevel[] {
    this.#bids ??= [...this.#bidLevels.values()].sort((a, b) => b.price - a.price);
    return this.#bids;
  }

  get asks(): readonly PriceLevel[] {
    this.#asks ??= [...this.#askLevels.values()].sort((a, b) => a.price - b.price);
    return this.#asks;
  }

  replace({ bids, asks }: Book): void {
    this.#bidLevels = new Map(bids.map((level) => [level.price, level]));
    this.#askLevels = new Map(asks.map((level) => [level.price, level]));
    this.#bids = null;
    this.#asks = null;
  }

  /** Quantity zero removes a level. */
  update({ bids, asks }: Book): void {
    applyChanges(this.#bidLevels, bids);
    applyChanges(this.#askLevels, asks);
    this.#bids = null;
    this.#asks = null;
  }
}

function applyChanges(levels: Map<number, PriceLevel>, changes: readonly PriceLevel[]): void {
  for (const level of changes) {
    if (level.quantity === 0) {
      levels.delete(level.price);
    } else {
      levels.set(level.price, level);
    }
  }
}
