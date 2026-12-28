import { useEffect, useState } from 'react';
import { ApiError, HttpClient } from '@tickforge/client';
import { LogoIcon } from '../components/icons.tsx';
import { BestPrices, LastPrice } from '../components/market-header.tsx';
import { OrderBookCard } from '../components/order-book.tsx';
import { LanguageButton } from '../components/shell.tsx';
import type { Messages } from '../i18n/en.ts';
import { useText } from '../i18n/language.tsx';
import { formatMinute } from '../lib/format.ts';
import { useSlice } from '../lib/slice.ts';
import { SessionContext } from '../market/context.ts';
import { MarketSession } from '../market/session.ts';

const ignore = () => undefined;

/** Longer than a start of the server with everything that belongs to it. */
const WAKING_LIMIT_MS = 120_000;
const WAKING_RETRY_MS = 2_000;

/** Refused without being executed, so asking again cannot open a second account. */
const isWaking = (failure: unknown) =>
  failure instanceof ApiError && failure.code === 'UNAVAILABLE';

async function openAccount(onWaking: () => void): Promise<string> {
  const http = new HttpClient({ baseUrl: location.origin });
  const deadline = Date.now() + WAKING_LIMIT_MS;
  for (;;) {
    try {
      return (await http.createAccount()).token;
    } catch (failure) {
      if (!isWaking(failure) || Date.now() > deadline) {
        throw failure;
      }
    }
    onWaking();
    await new Promise((resolve) => setTimeout(resolve, WAKING_RETRY_MS));
  }
}

/** The real market, so that a visitor sees what it is about. Hidden if it is empty. */
function Preview() {
  const text = useText().welcome;
  const [session] = useState(
    () =>
      new MarketSession(location.origin, null, {
        onUnauthorized: ignore,
        onMakerFills: ignore,
        onNewSeason: ignore,
      }),
  );
  const book = useSlice(session.book);
  const price = useSlice(session.lastPrice);
  useEffect(() => {
    session.open();
    return () => {
      session.close();
    };
  }, [session]);
  if (price === null || book === null || book.bids.length + book.asks.length === 0) {
    return null;
  }
  return (
    <SessionContext value={session}>
      <aside className="preview" aria-label={text.preview}>
        <p className="muted">{text.preview}</p>
        <LastPrice />
        <BestPrices />
        <OrderBookCard rows={5} />
      </aside>
    </SessionContext>
  );
}

function describeFailure(failure: unknown, text: Messages['welcome']): string {
  if (!(failure instanceof ApiError)) {
    return text.failed;
  }
  if (failure.status === 429) {
    // Rounded up to the next minute, because the time is shown without seconds.
    return text.limited(formatMinute(Date.now() + failure.retryAfterMs + 60_000));
  }
  return failure.status === 503 ? text.busy : text.failed;
}

export function WelcomeScreen({
  isExpired,
  onStart,
}: {
  readonly isExpired: boolean;
  readonly onStart: (token: string) => void;
}) {
  const { welcome: text, practiceLong } = useText();
  const [isOpening, setIsOpening] = useState(false);
  const [isMarketWaking, setIsMarketWaking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setIsOpening(true);
    setError(null);
    try {
      onStart(
        await openAccount(() => {
          setIsMarketWaking(true);
        }),
      );
    } catch (failure) {
      setError(describeFailure(failure, text));
      setIsOpening(false);
      setIsMarketWaking(false);
    }
  };

  return (
    <div className="welcome">
      <header className="welcome-top">
        <span className="brand">
          <LogoIcon />
          Tickforge
        </span>
        <LanguageButton />
      </header>
      <main id="content" className="welcome-main">
        <div className="welcome-text">
          <p className="badge">{practiceLong}</p>
          <h1>{text.heading}</h1>
          <p className="lead">{text.intro}</p>
          <ul>
            {text.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
          {isExpired && error === null && (
            <p className="banner" role="status">
              {text.expired}
            </p>
          )}
          {isMarketWaking && (
            <p className="banner" role="status">
              {text.waking}
            </p>
          )}
          {error !== null && (
            <p className="banner banner-error" role="alert">
              {error}
            </p>
          )}
          <button
            type="button"
            className="button button-accent"
            disabled={isOpening}
            onClick={() => void start()}
          >
            {isOpening ? text.starting : text.start}
          </button>
          <p className="note">{text.disclaimer}</p>
        </div>
        <Preview />
      </main>
    </div>
  );
}
