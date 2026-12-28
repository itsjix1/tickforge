import type {
  Account,
  AccountProfile,
  Book,
  CancelResult,
  Candle,
  CandleInterval,
  ErrorBody,
  Leaderboard,
  NewAccount,
  OpenOrder,
  OrderRequest,
  OrderResult,
  Trade,
} from '@tickforge/protocol';

/** The server answered with an error. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** There was no usable answer. A command may or may not have been executed. */
export class NetworkError extends Error {
  override readonly name = 'NetworkError';
}

export interface HttpClientOptions {
  /** For example `http://127.0.0.1:3000`. */
  readonly baseUrl: string;
  readonly token?: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof globalThis.fetch;
}

/** Typed access to the HTTP API. Every method makes exactly one request. */
export class HttpClient {
  readonly #baseUrl: string;
  readonly #token: string | undefined;
  readonly #timeoutMs: number;
  readonly #fetch: typeof globalThis.fetch;

  constructor({ baseUrl, token, timeoutMs = 15_000, fetch }: HttpClientOptions) {
    this.#baseUrl = baseUrl.replace(/\/+$/, '');
    this.#token = token;
    this.#timeoutMs = timeoutMs;
    // Browsers require that fetch is called as a function of the window.
    this.#fetch = fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  createAccount(): Promise<NewAccount> {
    return this.#request('POST', '/v1/accounts');
  }

  account(): Promise<Account> {
    return this.#request('GET', '/v1/account');
  }

  /** Name, kind and opening balance of the own account. */
  profile(): Promise<AccountProfile> {
    return this.#request('GET', '/v1/account/profile');
  }

  /** Labels the own account as a bot, for good. Repeating it is harmless. */
  declareBot(): Promise<AccountProfile> {
    return this.#request('POST', '/v1/account/bot');
  }

  /** With a token, the answer includes the own rank. */
  leaderboard(): Promise<Leaderboard> {
    return this.#request('GET', '/v1/leaderboard');
  }

  /**
   * After a `NetworkError` or the code `OUTCOME_UNKNOWN`, send the same order
   * again to learn its result. It is never executed twice.
   */
  placeOrder(order: OrderRequest): Promise<OrderResult> {
    return this.#request('POST', '/v1/orders', order);
  }

  cancelOrder(orderId: number): Promise<CancelResult> {
    return this.#request('DELETE', `/v1/orders/${orderId}`);
  }

  /** Own open orders with an ID above `after`, oldest first. */
  async openOrders({ limit = 1_000, after = 0 } = {}): Promise<OpenOrder[]> {
    const path = `/v1/orders?limit=${limit}&after=${after}`;
    return (await this.#request<{ orders: OpenOrder[] }>('GET', path)).orders;
  }

  book(levels = 100): Promise<Book> {
    return this.#request('GET', `/v1/book?levels=${levels}`);
  }

  /** Newest first. */
  async trades(limit = 50): Promise<Trade[]> {
    return (await this.#request<{ trades: Trade[] }>('GET', `/v1/trades?limit=${limit}`)).trades;
  }

  /** The latest candles that opened before `before`, oldest first. */
  async candles(
    interval: CandleInterval,
    { limit = 100, before }: { limit?: number; before?: number } = {},
  ): Promise<Candle[]> {
    const end = before === undefined ? '' : `&before=${before}`;
    const path = `/v1/candles?interval=${interval}&limit=${limit}${end}`;
    return (await this.#request<{ candles: Candle[] }>('GET', path)).candles;
  }

  async #request<Result>(method: string, path: string, body?: unknown): Promise<Result> {
    let status: number;
    let result: unknown;
    try {
      const response = await this.#fetch(this.#baseUrl + path, {
        method,
        headers: {
          ...(this.#token !== undefined && { authorization: `Bearer ${this.#token}` }),
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      status = response.status;
      result = await response.json();
    } catch (error) {
      throw new NetworkError(`${method} ${path} failed`, { cause: error });
    }
    if (status >= 200 && status < 300) {
      return result as Result;
    }
    const { error } = result as Partial<ErrorBody>;
    throw new ApiError(status, error?.code ?? 'UNKNOWN', error?.message ?? `Status ${status}`);
  }
}
