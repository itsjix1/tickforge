import { memo, useRef, useState } from 'react';
import type { Trade } from '@tickforge/client';
import { useText } from '../i18n/language.tsx';
import { formatQuantity, formatTicks, formatTime } from '../lib/format.ts';
import { useFlashWhenNew } from '../lib/hooks.ts';
import { useSlice } from '../lib/slice.ts';
import { useSession } from '../market/context.ts';
import { Empty, Loading, Num, SideLabel } from './basics.tsx';

const SHOWN = 40;

const TradeRow = memo(function TradeRow({
  trade,
  isNew,
}: {
  readonly trade: Trade;
  readonly isNew: boolean;
}) {
  const text = useText().trades;
  const ref = useRef<HTMLDivElement>(null);
  useFlashWhenNew(ref, isNew);
  const { takerSide, price, quantity, timestamp } = trade;
  return (
    <div className="row" role="row" ref={ref}>
      <span role="cell">
        <SideLabel side={takerSide}>
          <span className="visually-hidden">
            {takerSide === 'buy' ? text.bought : text.sold}{' '}
          </span>
          <Num>{formatTicks(price)}</Num>
        </SideLabel>
      </span>
      <span role="cell">
        <Num>{formatQuantity(quantity)}</Num>
      </span>
      <span role="cell" className="muted">
        <Num>{formatTime(timestamp)}</Num>
      </span>
    </div>
  );
});

export function RecentTradesCard() {
  const all = useText();
  const text = all.trades;
  const trades = useSlice(useSession().trades);
  // Trades from before the card was opened are not news.
  const newest = trades?.[0]?.tradeId ?? null;
  const [firstSeen, setFirstSeen] = useState(newest);
  if (firstSeen === null && newest !== null) {
    setFirstSeen(newest);
  }
  return (
    <section className="card trades-card" aria-labelledby="trades-heading">
      <h2 id="trades-heading">{text.heading}</h2>
      {trades === null ? (
        <Loading>{text.loading}</Loading>
      ) : trades.length === 0 ? (
        <Empty>{text.empty}</Empty>
      ) : (
        <div
          role="table"
          aria-labelledby="trades-heading"
          className="trades"
          // Keyboard users can scroll the list only if it can have the focus.
          tabIndex={0}
        >
          <div role="rowgroup" className="sticky-head">
            <div role="row" className="row row-head">
              <span role="columnheader">{all.book.price}</span>
              <span role="columnheader">{all.book.quantity}</span>
              <span role="columnheader">{text.time}</span>
            </div>
          </div>
          <div role="rowgroup">
            {trades.slice(0, SHOWN).map((trade) => (
              <TradeRow
                key={trade.tradeId}
                trade={trade}
                isNew={firstSeen !== null && trade.tradeId > firstSeen}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
