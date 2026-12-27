import { valueOf, type Quote, type Strategy } from './strategy.ts';

const MAX_OPEN_ORDERS = 4;
const CANCEL_CHANCE = 0.1;
const TAKER_CHANCE = 0.6;
/** Largest order relative to the value of the portfolio. */
const MAX_SHARE = 0.004;
/** Worst accepted price of an immediate order, relative to the best price. */
const SLIPPAGE = 0.001;
/** Furthest distance of a waiting order from the best price of its side. */
const DEPTH = 0.003;

/** Trades without a reason: random side, size and patience. */
export const randomTrader: Strategy = ({ book, prices, fairPrice, account, openOrders, random }) => {
  const cancel = openOrders
    .filter((_, index) => index < openOrders.length - MAX_OPEN_ORDERS || random() < CANCEL_CHANCE)
    .map((order) => order.orderId);

  const side = random() < 0.5 ? 'buy' : 'sell';
  const direction = side === 'buy' ? 1 : -1;
  const [opposite, own] = side === 'buy' ? [book.asks, book.bids] : [book.bids, book.asks];
  const best = opposite[0]?.price;
  const quantityAt = (price: number) =>
    Math.ceil((random() * MAX_SHARE * valueOf(account, price).value) / price);

  let quote: Quote | null = null;
  if (random() < TAKER_CHANCE) {
    if (best !== undefined) {
      const price = Math.max(1, Math.round(best * (1 + direction * SLIPPAGE)));
      quote = { type: 'ioc', side, price, quantity: quantityAt(best) };
    }
  } else {
    const reference = own[0]?.price ?? prices.at(-1) ?? fairPrice;
    const price = Math.max(1, Math.round(reference * (1 - direction * random() * DEPTH)));
    quote = { type: 'limit', side, price, quantity: quantityAt(price) };
  }
  return { cancel, place: quote === null ? [] : [quote] };
};
