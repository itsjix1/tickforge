import { useText } from '../i18n/language.tsx';
import { formatTicks } from '../lib/format.ts';
import { useSlice } from '../lib/slice.ts';
import { useIsLive } from '../market/connection.ts';
import { useSession } from '../market/context.ts';
import { Num } from './basics.tsx';
import { DirectionIcon } from './icons.tsx';

/** The last price, with its direction compared to the last different price. */
export function LastPrice() {
  const { market: text, status } = useText();
  const isLive = useIsLive();
  const trades = useSlice(useSession().trades);
  const price = trades?.[0]?.price;
  const previous = trades?.find((trade) => trade.price !== price)?.price;
  if (price === undefined) {
    return <p className="last-price-waiting">{text.waiting}</p>;
  }
  const isUp = previous === undefined ? null : price > previous;
  return (
    <p className="last-price">
      <span className="visually-hidden">{text.lastPrice} </span>
      <Num>{formatTicks(price)}</Num>
      {isUp !== null && (
        <span className={isUp ? 'direction side-buy' : 'direction side-sell'}>
          <DirectionIcon isUp={isUp} size={16} />
          <span className="visually-hidden">{isUp ? text.up : text.down}</span>
        </span>
      )}
      {!isLive && <span className="tag">{status.notLive}</span>}
    </p>
  );
}

/** Best prices right now. Also used by the explanations. */
export function BestPrices() {
  const text = useText().market;
  const book = useSlice(useSession().book);
  const bid = book?.bids[0]?.price;
  const ask = book?.asks[0]?.price;
  const values = [
    [text.bid, bid],
    [text.ask, ask],
    [text.spread, bid === undefined || ask === undefined ? undefined : ask - bid],
  ] as const;
  return (
    <dl className="best-prices">
      {values.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value === undefined ? text.none : <Num>{formatTicks(value)}</Num>}</dd>
        </div>
      ))}
    </dl>
  );
}

export function MarketHeader() {
  return (
    <div className="market-header">
      <LastPrice />
      <BestPrices />
    </div>
  );
}
