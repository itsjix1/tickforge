import type { PriceLevel } from '@tickforge/protocol';

/** Levels that turn `before` into `after`. Quantity zero removes a level. */
export function diffLevels(
  before: readonly PriceLevel[],
  after: readonly PriceLevel[],
): PriceLevel[] {
  const old = new Map(before.map((level) => [level.price, level]));
  const changes: PriceLevel[] = [];
  for (const level of after) {
    const previous = old.get(level.price);
    if (previous?.quantity !== level.quantity || previous.orderCount !== level.orderCount) {
      changes.push(level);
    }
    old.delete(level.price);
  }
  for (const price of old.keys()) {
    changes.push({ price, quantity: 0, orderCount: 0 });
  }
  return changes;
}
