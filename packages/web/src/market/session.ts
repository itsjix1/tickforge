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
  type Season,
  type StreamStatus,
  type Trade,
} from '@tickforge/client';
import { Slice } from '../lib/slice.ts';
import { loadSeason, saveSeason } from '../lib/storage.ts';
import { CandleHistory } from './candle-history.ts';
import { OrderDesk } from './order-desk.ts';
import { Presence, type PresenceState } from './presence.ts';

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

export interface SeasonClock extends Season {
  /** Add this to the time of this device to get the time of the server. */
  readonly offsetMs: number;
}

export interface SessionEvents {
  /** The server does not know the token. */
  readonly onUnauthorized: () => void;
  /** Own resting orders were filled by somebody else. */
  readonly onMakerFills: (fills: readonly AccountFill[]) => void;
  /** The market started again since this account was last used. */
  readonly onNewSeason: (number: number) => void;
}

/**
 * Live data and commands of one account. `null` means not received yet. Without a
 * token there is only public data.
 */
export class MarketSession {
  readonly http: HttpClient;
  readonly desk: OrderDesk;
  readonly status = new Slice<StreamStatus>('connecting');
  /** Connected, but orders wait until the database of the market is awake. */
  readonly isWaking = new Slice(false);
  /** Disconnected on purpose, because nobody uses this page. */
  readonly isPaused = new Slice(false);
  /** When the server was last heard before the connection was lost. */
  readonly lastLiveAt = new Slice<number | null>(null);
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
  readonly season = new Slice<SeasonClock | null>(null);
  readonly candles: Readonly<Record<CandleInterval, CandleHistory>>;
  readonly #stream: StreamClient;
  readonly #presence: Presence;
  readonly #events: SessionEvents;
  readonly #hasAccount: boolean;
  #profileTimer: ReturnType<typeof setTimeout> | undefined;
  #isLoadingProfile = false;
  #isOpen = false;

  constructor(baseUrl: string, token: string | null, events: SessionEvents) {
    this.#events = events;
    this.#hasAccount = token !== null;
    this.http = new HttpClient({ baseUrl, ...(token !== null && { token }) });
    this.desk = new OrderDesk(
      this.http,
      events.onUnauthorized,
      () => this.season.latest?.number ?? null,
    );
    this.#presence = new Presence({
      onChange: (state) => {
        this.#follow(state);
      },
      onKeepAwake: () => {
        // The answer does not matter, only that the host sees a request.
        this.http.health().catch(() => undefined);
      },
    });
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
          if (this.status.latest === 'connected' && status !== 'connected') {
            this.lastLiveAt.set(this.#stream.lastMessageAt);
          }
          this.status.set(status);
          this.isWaking.set(false);
          if (status === 'unauthorized') {
            events.onUnauthorized();
          }
        },
        onWaking: (isWaking) => {
          this.isWaking.set(isWaking);
        },
        onSeason: ({ season, time, isNew }) => {
          this.season.set({ ...season, offsetMs: time - Date.now() });
          if (isNew) {
            this.#startAgain();
          }
          if (this.#hasAccount) {
            const known = loadSeason();
            if (known !== season.number) {
              saveSeason(season.number);
            }
            // Without storage, only a change during this visit is noticed.
            if (isNew || (known !== null && known !== season.number)) {
              events.onNewSeason(season.number);
            }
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
          const known = isInitial ? [] : (this.fills.latest ?? []);
          this.fills.set([...fills.toReversed(), ...known].slice(0, KEPT_FILLS));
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
    this.isPaused.set(false);
    this.#stream.setViewer(this.#presence.start() === 'here');
    this.#stream.start();
    window.addEventListener('online', this.#changeNetwork);
    window.addEventListener('offline', this.#changeNetwork);
    if (this.#hasAccount) {
      void this.#loadProfile();
      this.desk.resume();
    }
  }

  close(): void {
    this.#isOpen = false;
    clearTimeout(this.#profileTimer);
    this.desk.close();
    this.#presence.stop();
    window.removeEventListener('online', this.#changeNetwork);
    window.removeEventListener('offline', this.#changeNetwork);
    this.#stream.close();
  }

  readonly retryNow = (): void => {
    this.#stream.retryNow();
  };

  /**
   * A connection often survives a change of the network only in appearance. A new attempt
   * tells at once how things are.
   */
  readonly #changeNetwork = (): void => {
    this.#stream.reconnect();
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
  #follow(state: PresenceState): void {
    if (state === 'away') {
      this.isPaused.set(true);
      this.#stream.close();
      return;
    }
    if (this.isPaused.latest) {
      this.isPaused.set(false);
      this.#stream.start();
    } else if (state === 'here') {
      this.#stream.resume();
    }
    this.#stream.setViewer(state === 'here');
  }

  /** Trades, orders and balances arrive again by themselves. */
  #startAgain(): void {
    for (const history of Object.values(this.candles)) {
      history.clear();
    }
    this.desk.clearAccepted();
    if (this.#hasAccount) {
      void this.#loadProfile();
    }
  }

  async #loadProfile(): Promise<void> {
    if (this.#isLoadingProfile) {
      return;
    }
    this.#isLoadingProfile = true;
    clearTimeout(this.#profileTimer);
    const season = this.season.latest?.number;
    try {
      this.profile.set(await this.http.profile());
    } catch (error) {
      if (this.#isOpen && !this.handleUnauthorized(error)) {
        this.#profileTimer = setTimeout(() => void this.#loadProfile(), PROFILE_RETRY_MS);
      }
    } finally {
      this.#isLoadingProfile = false;
    }
    if (season !== undefined && season !== this.season.latest?.number) {
      await this.#loadProfile(); // It may show the opening balance of the old season.
    }
  }
}
