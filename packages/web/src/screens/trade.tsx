import { useCallback, useEffect, useState } from 'react';
import { ActivityCard, type Notify } from '../components/activity.tsx';
import { tabPanelProps, Tabs } from '../components/basics.tsx';
import { ChartCard } from '../components/chart.tsx';
import { MarketHeader } from '../components/market-header.tsx';
import { OrderBookCard } from '../components/order-book.tsx';
import { OrderFormCard } from '../components/order-form.tsx';
import { RecentTradesCard } from '../components/recent-trades.tsx';
import { Tour, type TourStep } from '../components/tour.tsx';
import { useText } from '../i18n/language.tsx';
import { ticksToInput } from '../lib/format.ts';
import { useIsCompact, useBookRows } from '../lib/hooks.ts';
import type { Ticket } from '../lib/order-ticket.ts';
import { useSession } from '../market/context.ts';

type Panel = 'order' | 'book' | 'trades' | 'orders';

const PANEL_OF_STEP: Readonly<Record<TourStep, Panel | null>> = {
  chart: null,
  book: 'book',
  order: 'order',
  orders: 'orders',
};

export function TradeScreen({
  ticket,
  onTicket,
  notify,
  showsTour,
  onTourEnd,
}: {
  readonly ticket: Ticket;
  readonly onTicket: (change: Partial<Ticket>) => void;
  readonly notify: Notify;
  readonly showsTour: boolean;
  readonly onTourEnd: () => void;
}) {
  const text = useText();
  const { lastPrice } = useSession();
  const isCompact = useIsCompact();
  const bookRows = useBookRows();
  const [panel, setPanel] = useState<Panel>('order');
  const [step, setStep] = useState<TourStep>('chart');

  // Starts with a sensible price. Afterwards the field belongs to the user.
  const [isPriceSet, setIsPriceSet] = useState(ticket.price !== '');
  useEffect(() => {
    if (isPriceSet) {
      return;
    }
    const fill = () => {
      const price = lastPrice.latest;
      if (price !== null) {
        onTicket({ price: ticksToInput(price) });
        setIsPriceSet(true);
      }
    };
    fill();
    return lastPrice.subscribe(fill);
  }, [isPriceSet, lastPrice, onTicket]);

  const pickPrice = useCallback(
    (price: number) => {
      onTicket({ type: 'limit', price: ticksToInput(price) });
      setPanel('order');
    },
    [onTicket],
  );
  const changeTicket = useCallback(
    (change: Partial<Ticket>) => {
      setIsPriceSet(true);
      onTicket(change);
    },
    [onTicket],
  );
  const changeStep = (next: TourStep) => {
    setPanel(PANEL_OF_STEP[next] ?? panel);
    setStep(next);
  };

  const endTour = useCallback(() => {
    setPanel('order');
    setStep('chart');
    onTourEnd();
  }, [onTourEnd]);

  const order = <OrderFormCard ticket={ticket} onChange={changeTicket} />;
  return (
    <div className="trade">
      <h1 className="visually-hidden">{text.nav.trade}</h1>
      <MarketHeader />
      <ChartCard />
      {isCompact ? (
        <div className="trade-panels">
          <Tabs
            label={text.panels.label}
            prefix="trade"
            selected={panel}
            onSelect={setPanel}
            tabs={[
              { id: 'order', label: text.panels.order },
              { id: 'book', label: text.panels.book },
              { id: 'trades', label: text.panels.trades },
              { id: 'orders', label: text.panels.orders },
            ]}
          />
          <div {...tabPanelProps('trade', panel)}>
            {panel === 'order' && order}
            {panel === 'book' && <OrderBookCard rows={8} onPick={pickPrice} />}
            {panel === 'trades' && <RecentTradesCard />}
            {panel === 'orders' && <ActivityCard notify={notify} />}
          </div>
        </div>
      ) : (
        <>
          <OrderBookCard rows={bookRows} onPick={pickPrice} />
          <div className="trade-side">
            {order}
            <RecentTradesCard />
          </div>
          <ActivityCard notify={notify} />
        </>
      )}
      {showsTour && <Tour step={step} onStep={changeStep} onEnd={endTour} />}
    </div>
  );
}
