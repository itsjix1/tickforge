import { setTimeout as sleep } from 'node:timers/promises';
import {
  ApiError,
  HttpClient,
  NetworkError,
  reconnectDelay,
  type Account,
} from '@tickforge/client';
import type { Random } from './random.ts';
import type { RateLimiter } from './rate-limiter.ts';
import type { MarketView, Quote, Strategy } from './strategies/strategy.ts';

const RETRY = { minBackoffMs: 200, maxBackoffMs: 5_000 };

export interface TraderOptions {
  readonly name: string;
  readonly strategy: Strategy;
  readonly random: Random;
  readonly baseUrl: string;
  /** Always the same for this bot, also before its account exists. */
  readonly token: string;
  readonly limiter: RateLimiter;
  /** Makes the client order IDs of this process unique. */
  readonly runId: string;
  /** Aborted when no new orders should be started. */
  readonly stopping: AbortSignal;
  /** Aborted when even cancelling takes too long. */
  readonly abandoned: AbortSignal;
  readonly log: (message: string) => void;
  readonly fetch?: typeof globalThis.fetch;
}

/** True if the same request can succeed later. */
export function isTemporary(error: unknown): boolean {
  return (
    error instanceof NetworkError ||
    (error instanceof ApiError && (error.status >= 500 || error.status === 429))
  );
}

/** Backs off, and at least as long as the server asked for. */
export function retryDelay(
  error: unknown,
  attempt: number,
  limits: Parameters<typeof reconnectDelay>[1],
  random: Random,
): number {
  const asked = error instanceof ApiError ? error.retryAfterMs : 0;
  return Math.max(asked, reconnectDelay(attempt, limits, random));
}

/** One bot: an account, a strategy and strictly one command at a time. */
export class Trader {
  readonly #options: TraderOptions;
  readonly #client: HttpClient;
  #orderCount = 0;
  #isOpen = false;
  #isDeclared = false;

  constructor(options: TraderOptions) {
    this.#options = options;
    const { baseUrl, token, fetch } = options;
    this.#client = new HttpClient({ baseUrl, token, ...(fetch !== undefined && { fetch }) });
  }

  /** Decides once and carries the plan out while `isActive` stays true. */
  async trade(
    market: MarketView & { readonly season: number | null },
    isActive: () => boolean,
  ): Promise<void> {
    try {
      await this.#trade(market, isActive);
    } catch (error) {
      this.#forgetUnknownAccount(error);
      throw error;
    }
  }

  async #trade(
    { season, ...market }: MarketView & { readonly season: number | null },
    isActive: () => boolean,
  ): Promise<void> {
    const client = this.#client;
    await this.#openAccount();
    await this.#declareBot();
    const [account, openOrders] = await Promise.all([client.account(), client.openOrders()]);
    const { strategy, random } = this.#options;
    const plan = strategy({ ...market, account, openOrders, random });

    // Fills can only add to these amounts, so they are never too high.
    const budget = new Budget(account);
    for (const orderId of plan.cancel) {
      const order = openOrders.find((candidate) => candidate.orderId === orderId);
      const cancelled = await this.#cancel(client, orderId);
      if (order !== undefined) {
        budget.release(order.side, order.price, cancelled);
      }
    }
    for (const quote of plan.place) {
      const quantity = Math.min(quote.quantity, budget.affordable(quote));
      if (quantity >= 1 && isActive()) {
        budget.spend(quote, quantity);
        await this.#place(client, { ...quote, quantity }, season);
      }
    }
  }

  /** Cancels every open order, also those of an earlier run. */
  async cancelAll(): Promise<void> {
    const client = this.#client;
    try {
      for (;;) {
        const orders = await this.#retry(() => client.openOrders());
        if (orders.length === 0) {
          return;
        }
        for (const { orderId } of orders) {
          await this.#cancel(client, orderId);
        }
      }
    } catch (error) {
      if (!this.#forgetUnknownAccount(error)) {
        throw error;
      }
    }
  }

  /** True if the server does not know the account, for example a new server. */
  #forgetUnknownAccount(error: unknown): boolean {
    if (error instanceof ApiError && error.status === 401) {
      this.#isOpen = false;
      this.#isDeclared = false;
      return true;
    }
    return false;
  }

  /** Finds the account of an earlier run, or opens it. */
  async #openAccount(): Promise<void> {
    if (this.#isOpen) {
      return;
    }
    const { limiter, stopping, name, log } = this.#options;
    try {
      await this.#client.account();
    } catch (error) {
      if (!this.#forgetUnknownAccount(error)) {
        throw error;
      }
      await limiter.take(stopping);
      // Safe to repeat after a failure, because the token stays the same.
      const { accountId } = await this.#client.createAccount();
      log(`${name} opened account ${accountId}`);
    }
    this.#isOpen = true;
  }

  /** Accounts from before this label existed are declared later. */
  async #declareBot(): Promise<void> {
    if (!this.#isDeclared) {
      if ((await this.#client.profile()).kind !== 'bot') {
        const { limiter, stopping } = this.#options;
        await limiter.take(stopping);
        await this.#client.declareBot();
      }
      this.#isDeclared = true;
    }
  }

  async #place(client: HttpClient, quote: Quote, season: number | null): Promise<void> {
    const { limiter, runId, stopping, name, log } = this.#options;
    this.#orderCount += 1;
    const order = {
      ...quote,
      clientOrderId: `${name}-${runId}-${this.#orderCount}`,
      ...(season !== null && { season }),
    };
    await limiter.take(stopping);
    let isRetry = false;
    try {
      // The result must be known before the next balance is read. Sending the
      // same order again is safe, because the server executes it only once.
      await this.#retry(async () => {
        if (isRetry) {
          await limiter.take(this.#options.abandoned);
        }
        isRetry = true;
        return client.placeOrder(order);
      });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status === 401) {
        throw error;
      }
      log(`${name}: order refused with ${error.code}`);
    }
  }

  /** Returns the cancelled quantity, zero if the order was no longer open. */
  async #cancel(client: HttpClient, orderId: number): Promise<number> {
    const { limiter, abandoned } = this.#options;
    try {
      const { cancelledQuantity } = await this.#retry(async () => {
        await limiter.take(abandoned);
        return client.cancelOrder(orderId);
      });
      return cancelledQuantity;
    } catch (error) {
      if (error instanceof ApiError && error.status !== 401) {
        return 0;
      }
      throw error;
    }
  }

  async #retry<Result>(run: () => Promise<Result>): Promise<Result> {
    const { abandoned, random } = this.#options;
    for (let attempt = 1; ; attempt += 1) {
      abandoned.throwIfAborted();
      try {
        return await run();
      } catch (error) {
        if (!isTemporary(error)) {
          throw error;
        }
        await sleep(retryDelay(error, attempt, RETRY, random), undefined, { signal: abandoned });
      }
    }
  }
}

/** Amounts that are certainly available. */
class Budget {
  #cash: number;
  #asset: number;

  constructor({ cash, asset }: Account) {
    this.#cash = cash.available;
    this.#asset = asset.available;
  }

  affordable({ side, price }: Quote): number {
    return side === 'buy' ? Math.floor(this.#cash / price) : this.#asset;
  }

  spend({ side, price }: Quote, quantity: number): void {
    this.release(side, price, -quantity);
  }

  release(side: Quote['side'], price: number, quantity: number): void {
    if (side === 'buy') {
      this.#cash += price * quantity;
    } else {
      this.#asset += quantity;
    }
  }
}
