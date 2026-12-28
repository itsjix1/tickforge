import { memo, useRef, useState, type KeyboardEvent } from 'react';
import type { PriceLevel, Side } from '@tickforge/client';
import { useText } from '../i18n/language.tsx';
import { formatQuantity, formatTicks } from '../lib/format.ts';
import { useFlash } from '../lib/hooks.ts';
import { useSlice } from '../lib/slice.ts';
import { useSession } from '../market/context.ts';
import { Empty, Loading, Num } from './basics.tsx';

interface Row {
  readonly price: number;
  readonly quantity: number;
  /** Quantity up to and including this price. */
  readonly total: number;
}

function withTotals(levels: readonly PriceLevel[], count: number): Row[] {
  let total = 0;
  return levels.slice(0, count).map(({ price, quantity }) => {
    total += quantity;
    return { price, quantity, total };
  });
}

const BookRow = memo(function BookRow({
  id,
  side,
  price,
  quantity,
  total,
  share,
  isTabStop,
  isFixed,
}: Row & {
  readonly id: string;
  readonly side: Side;
  readonly share: number;
  readonly isTabStop: boolean;
  readonly isFixed: boolean;
}) {
  const text = useText().book;
  const ref = useRef<HTMLDivElement>(null);
  useFlash(ref, price, quantity);
  return (
    <div className={`row book-row book-${side}`} role="row" ref={ref} data-price={price}>
      <span className="depth" style={{ transform: `scaleX(${share.toFixed(3)})` }} />
      <span role="cell">
        {isFixed ? (
          <span className="book-price">
            <Num>{formatTicks(price)}</Num>
          </span>
        ) : (
          <button
            type="button"
            className="book-price"
            data-row={id}
            tabIndex={isTabStop ? 0 : -1}
            aria-label={text.usePrice(formatTicks(price))}
          >
            <Num>{formatTicks(price)}</Num>
          </button>
        )}
      </span>
      <span role="cell">
        <Num>{formatQuantity(quantity)}</Num>
      </span>
      <span role="cell" className="muted">
        <Num>{formatQuantity(total)}</Num>
      </span>
    </div>
  );
});

/** Rows are identified by their distance from the best price, so focus stays put. */
export function OrderBookCard({
  rows,
  onPick,
}: {
  readonly rows: number;
  /** Without it the prices are only shown and cannot be chosen. */
  readonly onPick?: (price: number) => void;
}) {
  const all = useText();
  const text = all.book;
  const book = useSlice(useSession().book);
  const [tabStop, setTabStop] = useState('sell-0');
  const asks = withTotals(book?.asks ?? [], rows);
  const bids = withTotals(book?.bids ?? [], rows);
  const deepest = Math.max(asks.at(-1)?.total ?? 0, bids.at(-1)?.total ?? 0, 1);
  const ids = [
    ...asks.map((_, index) => `sell-${index}`).reverse(),
    ...bids.map((_, index) => `buy-${index}`),
  ];
  const activeStop = ids.includes(tabStop) ? tabStop : (ids[Math.max(0, asks.length - 1)] ?? '');

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const next = step === undefined ? undefined : ids[ids.indexOf(activeStop) + step];
    if (next !== undefined) {
      event.preventDefault();
      setTabStop(next);
      event.currentTarget.querySelector<HTMLElement>(`[data-row="${next}"]`)?.focus();
    }
  };

  const renderRows = (side: Side, levels: readonly Row[]) =>
    levels.map((level, index) => {
      const id = `${side}-${index}`;
      return (
        <BookRow
          key={id}
          id={id}
          side={side}
          {...level}
          share={level.total / deepest}
          isTabStop={id === activeStop}
          isFixed={onPick === undefined}
        />
      );
    });
  const bestAsk = asks[0]?.price;
  const bestBid = bids[0]?.price;

  return (
    <section className="card book-card" aria-labelledby="book-heading" data-tour="book">
      <h2 id="book-heading">{text.heading}</h2>
      {book === null ? (
        <Loading>{text.loading}</Loading>
      ) : ids.length === 0 ? (
        <Empty>{text.empty}</Empty>
      ) : (
        <div
          role="table"
          aria-labelledby="book-heading"
          className={onPick === undefined ? 'book book-fixed' : 'book'}
          onKeyDown={move}
          onClick={(event) => {
            const row = (event.target as Element).closest<HTMLElement>('[data-price]');
            if (row?.dataset.price !== undefined) {
              onPick?.(Number(row.dataset.price));
            }
          }}
        >
          <div role="rowgroup">
            <div role="row" className="row row-head">
              <span role="columnheader">{text.price}</span>
              <span role="columnheader">{text.quantity}</span>
              <span role="columnheader">{text.total}</span>
            </div>
          </div>
          <div role="rowgroup" aria-label={text.asks} className="book-side book-asks">
            {asks.length === 0 ? (
              <div role="row" className="book-none">
                <span role="cell">{text.noAsks}</span>
              </div>
            ) : (
              renderRows('sell', asks).reverse()
            )}
          </div>
          <div role="rowgroup">
            <div role="row" className="book-spread">
              <span role="rowheader">{all.market.spread}</span>
              <span role="cell">
                {bestAsk === undefined || bestBid === undefined ? (
                  all.market.none
                ) : (
                  <Num>{formatTicks(bestAsk - bestBid)}</Num>
                )}
              </span>
            </div>
          </div>
          <div role="rowgroup" aria-label={text.bids} className="book-side">
            {bids.length === 0 ? (
              <div role="row" className="book-none">
                <span role="cell">{text.noBids}</span>
              </div>
            ) : (
              renderRows('buy', bids)
            )}
          </div>
        </div>
      )}
    </section>
  );
}
