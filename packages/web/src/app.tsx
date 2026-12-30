import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccountFill } from '@tickforge/client';
import type { Notify } from './components/activity.tsx';
import { Notices, type Notice } from './components/basics.tsx';
import { Shell } from './components/shell.tsx';
import { UpdatePrompt } from './components/update.tsx';
import type { Messages } from './i18n/en.ts';
import { useText } from './i18n/language.tsx';
import { formatQuantity, formatTicks } from './lib/format.ts';
import { useScreen } from './lib/hooks.ts';
import type { Ticket } from './lib/order-ticket.ts';
import {
  isTourDone,
  loadToken,
  savePendingOrder,
  saveSeason,
  saveToken,
  saveTourDone,
} from './lib/storage.ts';
import { SessionContext } from './market/context.ts';
import { MarketSession } from './market/session.ts';
import { HelpScreen } from './screens/help.tsx';
import { LeaderboardScreen } from './screens/leaderboard.tsx';
import { PortfolioScreen } from './screens/portfolio.tsx';
import { TradeScreen } from './screens/trade.tsx';
import { WelcomeScreen } from './screens/welcome.tsx';

const NEW_TICKET: Ticket = { side: 'buy', type: 'limit', price: '', quantity: '' };
const MAX_NOTICES = 3;

/** Events are put into words when they are shown, in the language of that moment. */
interface MarketNotice {
  readonly id: number;
  readonly content: string | AccountFill | { readonly newSeason: number };
  readonly tone: Notice['tone'];
}

let lastNoticeId = 0;

function addNotices(
  current: readonly MarketNotice[],
  added: readonly Omit<MarketNotice, 'id'>[],
): MarketNotice[] {
  return [...current, ...added.map((notice) => ({ ...notice, id: (lastNoticeId += 1) }))].slice(
    -MAX_NOTICES,
  );
}

function describe(
  content: MarketNotice['content'],
  { order, orders, season }: Messages,
): string {
  if (typeof content === 'string') {
    return content;
  }
  if ('newSeason' in content) {
    return season.started(formatQuantity(content.newSeason));
  }
  const { side, quantity, price } = content;
  const verb = side === 'buy' ? order.bought : order.sold;
  return `${orders.yourOrderFilled}: ${verb(formatQuantity(quantity), formatTicks(price))}`;
}

function Market({ token, onExpired }: { readonly token: string; readonly onExpired: () => void }) {
  const text = useText();
  const screen = useScreen();
  const [notices, setNotices] = useState<readonly MarketNotice[]>([]);
  const [ticket, setTicket] = useState(NEW_TICKET);
  const [showsTour, setShowsTour] = useState(() => !isTourDone());

  const notify = useCallback<Notify>((message, tone = 'info') => {
    setNotices((current) => addNotices(current, [{ content: message, tone }]));
  }, []);
  const dismiss = useCallback((id: number) => {
    setNotices((current) => current.filter((notice) => notice.id !== id));
  }, []);

  const [session] = useState(
    () =>
      new MarketSession(location.origin, token, {
        onUnauthorized: onExpired,
        onNewSeason: (number) => {
          setNotices((current) =>
            addNotices(current, [{ content: { newSeason: number }, tone: 'info' }]),
          );
        },
        onMakerFills: (fills) => {
          setNotices((current) =>
            addNotices(
              current,
              fills.map((fill) => ({ content: fill, tone: 'info' })),
            ),
          );
        },
      }),
  );
  useEffect(() => {
    session.open();
    return () => {
      session.close();
    };
  }, [session]);

  const shownScreen = useRef(screen);
  useEffect(() => {
    if (shownScreen.current !== screen) {
      shownScreen.current = screen;
      window.scrollTo(0, 0);
      document.getElementById('content')?.focus({ preventScroll: true });
    }
  }, [screen]);

  const changeTicket = useCallback((change: Partial<Ticket>) => {
    setTicket((current) => ({ ...current, ...change }));
  }, []);
  const endTour = useCallback(() => {
    saveTourDone();
    setShowsTour(false);
  }, []);

  return (
    <SessionContext value={session}>
      <Shell screen={screen} offersInstall={!showsTour}>
        {screen === 'trade' && (
          <TradeScreen
            ticket={ticket}
            onTicket={changeTicket}
            notify={notify}
            showsTour={showsTour}
            onTourEnd={endTour}
          />
        )}
        {screen === 'portfolio' && <PortfolioScreen />}
        {screen === 'leaderboard' && <LeaderboardScreen />}
        {screen === 'help' && (
          <HelpScreen
            onTour={() => {
              setShowsTour(true);
              location.hash = '#/trade';
            }}
          />
        )}
      </Shell>
      <Notices
        notices={notices.map(({ id, content, tone }) => ({
          id,
          tone,
          text: describe(content, text),
        }))}
        onDismiss={dismiss}
      >
        <UpdatePrompt />
      </Notices>
    </SessionContext>
  );
}

export function App() {
  const [token, setToken] = useState(loadToken);
  const [isExpired, setIsExpired] = useState(false);
  const start = (next: string) => {
    saveToken(next);
    saveSeason(null);
    setIsExpired(false);
    setToken(next);
  };
  const expire = useCallback(() => {
    saveToken(null);
    savePendingOrder(null);
    saveSeason(null);
    setIsExpired(true);
    setToken(null);
  }, []);
  return token === null ? (
    <WelcomeScreen isExpired={isExpired} onStart={start} />
  ) : (
    <Market key={token} token={token} onExpired={expire} />
  );
}
