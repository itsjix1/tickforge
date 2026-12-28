import {
  ApiError,
  HttpClient,
  StreamClient,
  type Account,
  type AccountFill,
  type AccountProfile,
  type Book,
  type CandleInterval,
  type ChannelName,
  type OpenOrder,
  type StreamStatus,
  type Trade,
} from '@tickforge/client';
import { Slice } from '../lib/slice.ts';
import { CandleHistory } from './candle-history.ts';
import { OrderDesk } from './order-desk.ts';

const KEPT_TRADES = 60;
const KEPT_FILLS = 100;
const PROFILE_RETRY_MS = 3_000;

const ACCOUNT_CHANNELS: readonly ChannelName[] = [
  { channel: 'account' },
  { channel: 'candles', interval: '1m' },
  { channel: 'candles', interval: '5m' },
  { channel: 'candles', interval: '15m' },
];

export interface OwnOrders {
  /** Newest first. */
  readonly orders: readonly OpenOrder[];
  readonly hasAll: boolean;
}

export interface SessionEvents {
  /** The server does not know the token. */
  readonly onUnauthorized: () => void;
  /** Own resting orders were filled by somebody else. */
  readonly onMakerFills: (fills: readonly AccountFill[]) => void;
}

/**
 * Live data and commands of one account. `null` means not received yet. Without a
 * token there is only public data.
 */
export class MarketSession {
  readonly http: HttpClient;
  readonly desk: OrderDesk;
  readonly status = new Slice<StreamStatus>('connecting');
  readonly book = new Slice<Book | null>(null);
  /** Newest first. */
  readonly trades = new Slice<readonly Trade[] | null>(null);
  readonly lastPrice = new Slice<number | null>(null);
  /** Price for valuations. */
  readonly referencePrice = new Slice<number | null>(null);
  readonly account = new Slice<Account | null>(null);
  readonly orders = new Slice<OwnOrders | null>(null);
  /** Newest first. */
  readonly fills = new Slice<readonly AccountFill[] | null>(null);
  readonly profile = new Slice<AccountProfile | null>(null);
  readonly candles: Readonly<Record<CandleInterval, CandleHistory>>;
  readonly #stream: StreamClient;
  readonly #events: SessionEvents;
  readonly #hasAccount: boolean;
  #profileTimer: ReturnType<typeof setTimeout> | undefined;
  #isLoadingProfile = false;
  #isOpen = false;

  constructor(baseUrl: string, token: string | null, events: SessionEvents) {
    this.#events = events;
    this.#hasAccount = token !== null;
    this.http = new HttpClient({ baseUrl, ...(token !== null && { token }) });
    this.desk = new OrderDesk(this.http, events.onUnauthorized);
    const history = (interval: CandleInterval) =>
      new CandleHistory((before, limit) => this.http.candles(interval, { before, limit }));
    this.candles = { '1m': history('1m'), '5m': history('5m'), '15m': history('15m') };
    this.#stream = new StreamClient({
      baseUrl,
      ...(token !== null && { token }),
      viewer: false,
      maxBackoffMs: 5_000,
      channels: [
        { channel: 'book' },
        { channel: 'trades' },
        ...(token === null ? [] : ACCOUNT_CHANNELS),
      ],
      handlers: {
        onStatus: (status) => {
          this.status.set(status);
          if (status === 'unauthorized') {
            events.onUnauthorized();
          }
        },
        onBook: ({ bids, asks }) => {
          this.book.set({ bids, asks });
        },
        onTrades: ({ trades, isInitial, referencePrice }) => {
          const known = isInitial ? [] : (this.trades.latest ?? []);
          this.trades.set([...trades.toReversed(), ...known].slice(0, KEPT_TRADES));
          this.lastPrice.set(trades.at(-1)?.price ?? null);
          this.referencePrice.set(referencePrice);
          if (this.profile.latest?.opening.price === null && trades.length > 0) {
            void this.#loadProfile();
          }
        },
        onCandles: ({ interval, candles, isSnapshot }) => {
          if (isSnapshot) {
            this.candles[interval].replace(candles);
          } else {
            this.candles[interval].update(candles);
          }
        },
        onAccount: ({ account, openOrders, hasAllOrders }, { fills, isInitial }) => {
          this.account.set(account);
          this.orders.set({ orders: [...openOrders.values()].reverse(), hasAll: hasAllOrders });
          this.fills.set(
            [...fills.toReversed(), ...(this.fills.latest ?? [])].slice(0, KEPT_FILLS),
          );
          const makerFills = isInitial ? [] : fills.filter((fill) => fill.role === 'maker');
          if (makerFills.length > 0) {
            events.onMakerFills(makerFills);
          }
        },
      },
    });
  }

  /** Can be opened again after `close`. */
  open(): void {
    this.#isOpen = true;
    this.#watchVisibility();
    this.#stream.start();
    document.addEventListener('visibilitychange', this.#watchVisibility);
    window.addEventListener('online', this.retryNow);
    if (this.#hasAccount) {
      void this.#loadProfile();
      this.desk.resume();
    }
  }

  close(): void {
    this.#isOpen = false;
    clearTimeout(this.#profileTimer);
    this.desk.close();
    document.removeEventListener('visibilitychange', this.#watchVisibility);
    window.removeEventListener('online', this.retryNow);
    this.#stream.close();
  }

  readonly retryNow = (): void => {
    this.#stream.retryNow();
  };

  /** Reports a 401 of any command. Returns true if it was one. */
  handleUnauthorized(error: unknown): boolean {
    if (error instanceof ApiError && error.status === 401) {
      this.#events.onUnauthorized();
      return true;
    }
    return false;
  }

  /** The bots trade only while somebody is looking at a visible tab. */
  readonly #watchVisibility = (): void => {
    const isVisible = document.visibilityState === 'visible';
    this.#stream.setViewer(isVisible);
    if (isVisible) {
      this.#stream.retryNow();
    }
  };

  async #loadProfile(): Promise<void> {
    if (this.#isLoadingProfile) {
      return;
    }
    this.#isLoadingProfile = true;
    clearTimeout(this.#profileTimer);
    try {
      this.profile.set(await this.http.profile());
    } catch (error) {
      if (this.#isOpen && !this.handleUnauthorized(error)) {
        this.#profileTimer = setTimeout(() => void this.#loadProfile(), PROFILE_RETRY_MS);
      }
    } finally {
      this.#isLoadingProfile = false;
    }
  }
}
