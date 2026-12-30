import { randomBytes } from 'node:crypto';
import { EventEmitter, once, setMaxListeners } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { ApiError, StreamClient } from '@tickforge/client';
import { botToken } from './bot-token.ts';
import type { BotConfig } from './config.ts';
import { FairPrice, STEP_MS } from './fair-price.ts';
import { seededRandom } from './random.ts';
import { RateLimiter, type Clock } from './rate-limiter.ts';
import { marketMaker } from './strategies/market-maker.ts';
import { randomTrader } from './strategies/random-trader.ts';
import type { MarketView, Strategy } from './strategies/strategy.ts';
import { trendFollower } from './strategies/trend-follower.ts';
import { isTemporary, retryDelay, Trader } from './trader.ts';

const KEPT_PRICES = 200;
const RETRY = { minBackoffMs: 500, maxBackoffMs: 5_000 };

/** Shutdown takes at most this long plus the time for so many cancels. */
const SHUTDOWN_TIMEOUT_MS = 10_000;
const SHUTDOWN_CANCELS = 60;

const KINDS = [
  { name: 'maker', count: 'marketMakers', strategy: marketMaker, pauseMs: 1_500 },
  { name: 'random', count: 'randomTraders', strategy: randomTrader, pauseMs: 1_500 },
  { name: 'trend', count: 'trendFollowers', strategy: trendFollower, pauseMs: 3_000 },
] as const satisfies readonly {
  name: string;
  count: keyof BotConfig;
  strategy: Strategy;
  pauseMs: number;
}[];

export interface BotsOptions {
  readonly log: (message: string) => void;
  readonly fetch?: typeof globalThis.fetch;
  /** Measures the global rate cap, by default in real time. */
  readonly clock?: Clock;
}

/**
 * Runs all bots against one server, only while somebody watches the market.
 * Without viewers they cancel their orders and send no commands.
 */
export class Bots {
  readonly #config: BotConfig;
  readonly #log: (message: string) => void;
  readonly #stream: StreamClient;
  readonly #traders: { readonly trader: Trader; readonly pauseMs: number }[] = [];
  readonly #stopping = new AbortController();
  readonly #abandoned = new AbortController();
  readonly #events = new EventEmitter();
  readonly #random: () => number;
  #fairPrice: FairPrice | null = null;
  #prices: number[] = [];
  #isActive = false;
  #idleTimer: NodeJS.Timeout | null = null;
  #priceTimer: NodeJS.Timeout | null = null;
  #running: Promise<unknown> = Promise.resolve();
  #stopped: Promise<boolean> | null = null;

  constructor(config: BotConfig, { log, fetch, clock }: BotsOptions) {
    this.#config = config;
    this.#log = log;
    this.#random = seededRandom(config.seed);
    // Every bot waits on these at the same time.
    this.#events.setMaxListeners(0);
    setMaxListeners(0, this.#stopping.signal, this.#abandoned.signal);

    const shared = {
      baseUrl: config.baseUrl,
      limiter: new RateLimiter(config.maxCommandsPerSecond, clock),
      runId: `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`,
      stopping: this.#stopping.signal,
      abandoned: this.#abandoned.signal,
      log,
      ...(fetch !== undefined && { fetch }),
    };
    for (const { name, count, strategy, pauseMs } of KINDS) {
      for (let number = 1; number <= config[count]; number += 1) {
        // Own random numbers make a bot independent of the others' timing.
        const random = seededRandom(config.seed + 1_000 * (this.#traders.length + 1));
        const botName = `${name}-${number}`;
        const token = botToken(config.secret, botName);
        const trader = new Trader({ ...shared, name: botName, token, strategy, random });
        this.#traders.push({ trader, pauseMs });
      }
    }
    this.#stream = new StreamClient({
      baseUrl: config.baseUrl,
      viewer: false,
      channels: [{ channel: 'book' }, { channel: 'trades' }, { channel: 'viewers' }],
      handlers: {
        onStatus: (status) => {
          if (status !== 'connected') {
            this.#updateViewers(0);
          }
          if (status === 'unsupported') {
            log('The server speaks another version of the stream protocol');
          }
        },
        onViewers: (viewers) => {
          this.#updateViewers(viewers);
        },
        onTrades: ({ trades, isInitial }) => {
          const prices = trades.map((trade) => trade.price);
          this.#prices = [...(isInitial ? [] : this.#prices), ...prices].slice(-KEPT_PRICES);
        },
      },
    });
  }

  get isActive(): boolean {
    return this.#isActive && !this.#stopping.signal.aborted;
  }

  start(): void {
    this.#log('Waiting for somebody to watch the market');
    this.#stream.start();
    this.#running = Promise.all(
      this.#traders.map(({ trader, pauseMs }) => this.#run(trader, pauseMs)),
    );
  }

  /** Cancels all open orders. Returns false if that was not possible in time. */
  stop(): Promise<boolean> {
    this.#stopped ??= this.#stop();
    return this.#stopped;
  }

  async #stop(): Promise<boolean> {
    this.#stopping.abort();
    this.#setActive(false);
    this.#clearIdleTimer();
    this.#stream.close();
    const limitMs =
      SHUTDOWN_TIMEOUT_MS + (SHUTDOWN_CANCELS / this.#config.maxCommandsPerSecond) * 1_000;
    const deadline = setTimeout(() => {
      this.#abandoned.abort();
    }, limitMs);
    try {
      await this.#running;
      const results = await Promise.allSettled(
        this.#traders.map(({ trader }) => trader.cancelAll()),
      );
      return results.every((result) => result.status === 'fulfilled');
    } finally {
      clearTimeout(deadline);
    }
  }

  async #run(trader: Trader, pauseMs: number): Promise<void> {
    const signal = this.#stopping.signal;
    let failures = 0;
    while (!this.#stopping.signal.aborted) {
      try {
        if (this.#isActive) {
          await trader.trade(this.#view(), () => this.isActive);
          failures = 0;
          await sleep((pauseMs * (0.5 + this.#random())) / this.#config.activity, undefined, {
            signal,
          });
        } else {
          await trader.cancelAll();
          failures = 0;
          await this.#waitUntilActive(signal);
        }
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        failures += 1;
        const isNewServer = error instanceof ApiError && error.status === 401;
        if (!isTemporary(error) && !isNewServer) {
          this.#log(`Unexpected error: ${error instanceof Error ? error.message : String(error)}`);
        }
        await sleep(retryDelay(error, failures, RETRY, this.#random), undefined, { signal }).catch(
          () => undefined,
        );
      }
    }
  }

  async #waitUntilActive(signal: AbortSignal): Promise<void> {
    if (!this.#isActive) {
      await once(this.#events, 'active', { signal });
    }
  }

  #view(): MarketView & { readonly season: number | null } {
    const { meanPrice, seed } = this.#config;
    // Continues near the last price, so that a restart causes no jump.
    this.#fairPrice ??= new FairPrice(
      meanPrice,
      seededRandom(seed),
      Math.min(meanPrice * 1.1, Math.max(meanPrice * 0.9, this.#prices.at(-1) ?? meanPrice)),
    );
    return {
      season: this.#stream.seasonNumber,
      fairPrice: this.#fairPrice.value,
      book: this.#stream.isSynchronized('book') ? this.#stream.book : { bids: [], asks: [] },
      prices: this.#prices,
    };
  }

  #updateViewers(viewers: number): void {
    if (this.#stopping.signal.aborted) {
      return;
    }
    if (viewers > 0) {
      this.#clearIdleTimer();
      this.#setActive(true);
    } else if (this.#isActive) {
      // Short interruptions, such as a reloaded page, do not stop the market.
      this.#idleTimer ??= setTimeout(() => {
        this.#idleTimer = null;
        this.#setActive(false);
      }, this.#config.idleAfterMs);
    }
  }

  #clearIdleTimer(): void {
    if (this.#idleTimer !== null) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = null;
    }
  }

  #setActive(isActive: boolean): void {
    if (isActive === this.#isActive) {
      return;
    }
    this.#isActive = isActive;
    if (isActive) {
      this.#log('Somebody is watching: trading');
      this.#priceTimer = setInterval(() => this.#fairPrice?.step(), STEP_MS);
      this.#events.emit('active');
    } else {
      if (!this.#stopping.signal.aborted) {
        this.#log('Nobody is watching: cancelling all orders and pausing');
      }
      if (this.#priceTimer !== null) {
        clearInterval(this.#priceTimer);
      }
    }
  }
}
