import { NOTHING, valueOf, type Strategy } from './strategy.ts';

const FAST_TRADES = 10;
export const SLOW_TRADES = 40;
/** Relative distance of the averages that counts as a trend. */
const THRESHOLD = 0.0003;
/** Share of the asset to hold in a rising and in a falling market. */
const TARGET_SHARES = { up: 0.8, down: 0.2 };
/** Largest order relative to the value of the portfolio. */
const STEP_SHARE = 0.01;
const SLIPPAGE = 0.001;

/**
 * Buys when a fast moving average of the trade prices is above a slow one and
 * sells when it is below, in small steps up to a target position.
 */
export const trendFollower: Strategy = ({ prices, book, account, openOrders }) => {
  const last = prices.at(-1);
  if (last === undefined || prices.length < SLOW_TRADES) {
    return NOTHING;
  }
  const trend = average(prices, FAST_TRADES) / average(prices, SLOW_TRADES) - 1;
  if (Math.abs(trend) < THRESHOLD) {
    return NOTHING;
  }
  const side = trend > 0 ? 'buy' : 'sell';
  const { value, assetShare } = valueOf(account, last);
  const missing =
    side === 'buy' ? TARGET_SHARES.up - assetShare : assetShare - TARGET_SHARES.down;
  const best = (side === 'buy' ? book.asks : book.bids)[0]?.price;
  if (best === undefined || missing <= 0) {
    return NOTHING;
  }
  const quantity = Math.floor((Math.min(missing, STEP_SHARE) * value) / best);
  const price = Math.max(1, Math.round(best * (1 + (side === 'buy' ? SLIPPAGE : -SLIPPAGE))));
  return {
    cancel: openOrders.map((order) => order.orderId),
    place: quantity < 1 ? [] : [{ type: 'ioc', side, price, quantity }],
  };
};

function average(prices: readonly number[], count: number): number {
  const latest = prices.slice(-count);
  return latest.reduce((sum, price) => sum + price, 0) / latest.length;
}
