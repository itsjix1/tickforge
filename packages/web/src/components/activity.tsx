import { memo, useRef, useState } from 'react';
import { ApiError, type AccountFill, type OpenOrder } from '@tickforge/client';
import { useText } from '../i18n/language.tsx';
import { formatQuantity, formatTicks, formatTime } from '../lib/format.ts';
import { useFlash } from '../lib/hooks.ts';
import { useSlice } from '../lib/slice.ts';
import { useSession } from '../market/context.ts';
import { Empty, Loading, Num, SideLabel, tabPanelProps, Tabs } from './basics.tsx';

export type Notify = (text: string, tone?: 'info' | 'error') => void;

const OrderRow = memo(function OrderRow({
  order,
  notify,
}: {
  readonly order: OpenOrder;
  readonly notify: Notify;
}) {
  const all = useText();
  const text = all.orders;
  const session = useSession();
  const ref = useRef<HTMLDivElement>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const { orderId, side, price, quantity, remainingQuantity } = order;
  useFlash(ref, orderId, remainingQuantity);
  const sideName = side === 'buy' ? all.order.buy : all.order.sell;

  const cancel = async () => {
    setIsCancelling(true);
    try {
      await session.http.cancelOrder(orderId);
      notify(text.cancelled);
    } catch (error) {
      if (session.handleUnauthorized(error)) {
        return;
      }
      const isClosed = error instanceof ApiError && error.code === 'ORDER_NOT_OPEN';
      const isTooFast = error instanceof ApiError && error.status === 429;
      notify(
        isClosed ? text.notOpen : isTooFast ? text.cancelTooFast : text.cancelFailed,
        isClosed ? 'info' : 'error',
      );
      // The row disappears when the stream reports the closed order.
      setIsCancelling(false);
    }
  };

  return (
    <div className="row order-row" role="row" ref={ref}>
      <span role="cell">
        <SideLabel side={side}>{sideName}</SideLabel>
      </span>
      <span role="cell">
        <Num>{formatTicks(price)}</Num>
      </span>
      <span role="cell">
        <Num className="order-filled">
          {formatQuantity(quantity - remainingQuantity)}
          <span className="muted"> / {formatQuantity(quantity)}</span>
        </Num>
      </span>
      <span role="cell" className="wide-only">
        <Num>{formatTicks(BigInt(price) * BigInt(quantity))}</Num>
      </span>
      <span role="cell">
        <button
          type="button"
          className="small-button"
          disabled={isCancelling}
          aria-label={text.cancelOrder(sideName, formatQuantity(quantity), formatTicks(price))}
          onClick={() => void cancel()}
        >
          {text.cancel}
        </button>
      </span>
    </div>
  );
});

function OpenOrders({ notify }: { readonly notify: Notify }) {
  const text = useText().orders;
  const own = useSlice(useSession().orders);
  if (own === null) {
    return <Loading>{text.loading}</Loading>;
  }
  if (own.orders.length === 0) {
    return <Empty>{text.empty}</Empty>;
  }
  return (
    <>
      <div role="table" aria-label={text.heading} className="activity-table">
        <div role="rowgroup" className="sticky-head">
          <div role="row" className="row order-row row-head">
            <span role="columnheader">{text.side}</span>
            <span role="columnheader">{text.price}</span>
            <span role="columnheader">{text.filled}</span>
            <span role="columnheader" className="wide-only">
              {text.value}
            </span>
            <span role="columnheader">
              <span className="visually-hidden">{text.cancel}</span>
            </span>
          </div>
        </div>
        <div role="rowgroup">
          {own.orders.map((order) => (
            <OrderRow key={order.orderId} order={order} notify={notify} />
          ))}
        </div>
      </div>
      {!own.hasAll && <p className="hint">{text.more}</p>}
    </>
  );
}

const FillRow = memo(function FillRow({ fill }: { readonly fill: AccountFill }) {
  const text = useText().order;
  const { side, price, quantity, timestamp } = fill;
  return (
    <div className="row fill-row" role="row">
      <span role="cell">
        <SideLabel side={side}>{side === 'buy' ? text.buy : text.sell}</SideLabel>
      </span>
      <span role="cell">
        <Num>{formatTicks(price)}</Num>
      </span>
      <span role="cell">
        <Num>{formatQuantity(quantity)}</Num>
      </span>
      <span role="cell" className="wide-only">
        <Num>{formatTicks(BigInt(price) * BigInt(quantity))}</Num>
      </span>
      <span role="cell" className="muted">
        <Num>{formatTime(timestamp)}</Num>
      </span>
    </div>
  );
});

function Fills() {
  const text = useText().orders;
  const fills = useSlice(useSession().fills);
  if (fills === null) {
    return <Loading>{text.loading}</Loading>;
  }
  if (fills.length === 0) {
    return <Empty>{text.emptyFills}</Empty>;
  }
  return (
    <div role="table" aria-label={text.fills} className="activity-table" tabIndex={0}>
      <div role="rowgroup" className="sticky-head">
        <div role="row" className="row fill-row row-head">
          <span role="columnheader">{text.side}</span>
          <span role="columnheader">{text.price}</span>
          <span role="columnheader">{text.quantity}</span>
          <span role="columnheader" className="wide-only">
            {text.value}
          </span>
          <span role="columnheader">{text.time}</span>
        </div>
      </div>
      <div role="rowgroup">
        {fills.map((fill) => (
          // Both sides of a trade with oneself share the trade ID.
          <FillRow key={`${fill.tradeId}-${fill.role}`} fill={fill} />
        ))}
      </div>
    </div>
  );
}

export function ActivityCard({ notify }: { readonly notify: Notify }) {
  const text = useText().orders;
  const own = useSlice(useSession().orders);
  const [tab, setTab] = useState<'orders' | 'fills'>('orders');
  return (
    <section className="card activity-card" aria-label={text.panel} data-tour="orders">
      <Tabs
        label={text.panel}
        prefix="activity"
        selected={tab}
        onSelect={setTab}
        tabs={[
          { id: 'orders', label: text.heading, count: own?.orders.length ?? 0 },
          { id: 'fills', label: text.fills },
        ]}
      />
      <div {...tabPanelProps('activity', tab)} className="activity-panel">
        {tab === 'orders' ? <OpenOrders notify={notify} /> : <Fills />}
      </div>
    </section>
  );
}
