import { createLevel, type PriceLevel, type RestingOrder } from './price-level.ts';
import { PriceTree } from './price-tree.ts';
import type {
  DepthLevel,
  LevelSnapshot,
  OrderSnapshot,
  RestingOrderView,
  Side,
} from './types.ts';

/** One side of the book: a price tree plus a direct reference to its best level. */
export class BookSide {
  readonly #side: Side;
  readonly #tree = new PriceTree();
  #best: PriceLevel | null = null;

  constructor(side: Side) {
    this.#side = side;
  }

  get best(): PriceLevel | null {
    return this.#best;
  }

  /** Adds an order at the back of the queue for its price. */
  append(id: number, price: number, quantity: number): RestingOrder {
    const level = this.#tree.find(price) ?? this.#addLevel(price);
    const order: RestingOrder = {
      id,
      side: this.#side,
      level,
      remaining: quantity,
      previous: level.tail,
      next: null,
    };
    if (level.tail === null) {
      level.head = order;
    } else {
      level.tail.next = order;
    }
    level.tail = order;
    level.quantity += quantity;
    level.orderCount += 1;
    return order;
  }

  /** Reduces an order in place, keeping its queue position. */
  reduce(order: RestingOrder, quantity: number): void {
    order.remaining -= quantity;
    order.level.quantity -= quantity;
  }

  /** Unlinks an order and drops its level if that leaves it empty. */
  remove(order: RestingOrder): void {
    const { level, previous, next } = order;
    if (previous === null) {
      level.head = next;
    } else {
      previous.next = next;
    }
    if (next === null) {
      level.tail = previous;
    } else {
      next.previous = previous;
    }
    level.quantity -= order.remaining;
    level.orderCount -= 1;
    if (level.orderCount === 0) {
      this.#removeLevel(level);
    }
  }

  /** Aggregated levels, best price first. The side must not change meanwhile. */
  *levels(): Generator<DepthLevel, void> {
    for (const { price, quantity, orderCount } of this.#bestFirst()) {
      yield { price, quantity, orderCount };
    }
  }

  /** Orders in the sequence in which they would trade. The same rule applies. */
  *orders(): Generator<RestingOrderView, void> {
    for (const level of this.#bestFirst()) {
      for (let order = level.head; order !== null; order = order.next) {
        yield { orderId: order.id, price: level.price, remaining: order.remaining };
      }
    }
  }

  depth(maxLevels: number): DepthLevel[] {
    const result: DepthLevel[] = [];
    for (const level of this.levels()) {
      if (result.length >= maxLevels) {
        break;
      }
      result.push(level);
    }
    return result;
  }

  snapshot(): LevelSnapshot[] {
    return Array.from(this.#bestFirst(), (level) => {
      const orders: OrderSnapshot[] = [];
      for (let order = level.head; order !== null; order = order.next) {
        orders.push({ orderId: order.id, remaining: order.remaining });
      }
      return { price: level.price, orders };
    });
  }

  #bestFirst(): Iterable<PriceLevel> {
    return this.#tree.levels(this.#side === 'buy' ? 'descending' : 'ascending');
  }

  #addLevel(price: number): PriceLevel {
    const level = createLevel(price);
    this.#tree.insert(level);
    const best = this.#best;
    if (best === null || (this.#side === 'buy' ? price > best.price : price < best.price)) {
      this.#best = level;
    }
    return level;
  }

  #removeLevel(level: PriceLevel): void {
    this.#tree.remove(level.price);
    if (level === this.#best) {
      this.#best = this.#side === 'buy' ? this.#tree.highest() : this.#tree.lowest();
    }
  }
}
