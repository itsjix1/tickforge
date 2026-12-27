import type { OpenOrder, Side } from '@tickforge/client';
import { valueOf, type Quote, type Strategy } from './strategy.ts';

/** Quotes on each side. */
const LEVELS = 4;
/** Distances relative to the price. */
const HALF_SPREAD = 0.0008;
const LEVEL_GAP = 0.0007;
const TOLERANCE = 0.0003;
/** Size of one quote relative to the value of the portfolio. */
const QUOTE_SHARE = 0.01;
/** Furthest shift of the quotes, reached when only one asset is held. */
const MAX_SKEW = 0.004;
/** The asset's share of the portfolio stays inside 0.5 ± this range. */
const INVENTORY_RANGE = 0.35;

/**
 * Offers to buy and to sell around the fair price and earns the spread.
 *
 * Inventory control: with too much of the asset it lowers both prices, so that
 * it sells more easily, and makes smaller bids, down to none at the limit.
 * With too little it does the opposite.
 */
export const marketMaker: Strategy = ({ fairPrice, account, openOrders }) => {
  const { value, assetShare } = valueOf(account, fairPrice);
  const excess = assetShare - 0.5;
  const center = fairPrice * (1 - 2 * excess * MAX_SKEW);

  const remaining = [...openOrders];
  const place: Quote[] = [];
  for (const side of ['buy', 'sell'] as const) {
    const direction = side === 'buy' ? -1 : 1;
    const room = 1 + (direction * excess) / INVENTORY_RANGE;
    const share = QUOTE_SHARE * Math.min(1, Math.max(0, room));
    for (let level = 0; level < LEVELS; level += 1) {
      const distance = HALF_SPREAD + level * LEVEL_GAP;
      const exact = center * (1 + direction * distance);
      const price = Math.max(1, side === 'buy' ? Math.floor(exact) : Math.ceil(exact));
      const quantity = Math.floor((value * share) / price);
      if (quantity < 1) {
        continue;
      }
      // A quote that is still good keeps its place in the queue.
      const index = remaining.findIndex((order) => isCloseTo(order, side, price, quantity));
      if (index >= 0) {
        remaining.splice(index, 1);
      } else {
        place.push({ type: 'limit', side, price, quantity });
      }
    }
  }
  return { cancel: remaining.map((order) => order.orderId), place };
};

function isCloseTo(order: OpenOrder, side: Side, price: number, quantity: number): boolean {
  return (
    order.side === side &&
    Math.abs(order.price - price) <= Math.max(1, price * TOLERANCE) &&
    order.remainingQuantity >= quantity / 2 &&
    order.remainingQuantity <= quantity * 2
  );
}
