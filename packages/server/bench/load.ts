import { Pool } from 'undici';

const ACCOUNTS = 100;

/** Small deterministic generator, so that every run sends similar traffic. */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export interface LoadResult {
  readonly seconds: number;
  /** One round trip per command in milliseconds, sorted. */
  readonly latencies: Float64Array;
  /** Number of responses by HTTP status. */
  readonly statuses: ReadonlyMap<number, number>;
}

/** Sends commands over persistent connections, one at a time on each. */
export class LoadGenerator {
  readonly #pool: Pool;
  readonly #tokens: string[] = [];
  #run = 0;

  constructor(url: string, connections: number) {
    this.#pool = new Pool(url, { connections, pipelining: 1 });
  }

  async openAccounts(): Promise<number> {
    for (let i = 0; i < ACCOUNTS; i += 1) {
      const { body } = await this.#pool.request({ method: 'POST', path: '/v1/accounts' });
      this.#tokens.push(((await body.json()) as { token: string }).token);
    }
    return ACCOUNTS;
  }

  /**
   * About 20% cancels, 60% limit, 12% IOC and 8% market orders, on prices that
   * overlap enough for frequent trades.
   */
  async send(commands: number, concurrency: number): Promise<LoadResult> {
    this.#run += 1;
    const latencies = new Float64Array(commands);
    const statuses = new Map<number, number>();
    let next = 0;

    const worker = async (id: number) => {
      const random = createRandom(this.#run * 1_000 + id);
      const authorization = `Bearer ${this.#tokens[id % ACCOUNTS] ?? ''}`;
      const resting: number[] = [];
      for (let index = next++; index < commands; index = next++) {
        const cancelled = random() < 0.25 ? resting.shift() : undefined;
        const start = performance.now();
        const response = await this.#pool.request(
          cancelled === undefined
            ? {
                method: 'POST',
                path: '/v1/orders',
                headers: { authorization, 'content-type': 'application/json' },
                body: JSON.stringify(createOrder(random, `r${this.#run}-${index}`)),
              }
            : {
                method: 'DELETE',
                path: `/v1/orders/${cancelled}`,
                headers: { authorization },
              },
        );
        const result = (await response.body.json()) as { status?: string; orderId?: number };
        latencies[index] = performance.now() - start;

        const { statusCode } = response;
        statuses.set(statusCode, (statuses.get(statusCode) ?? 0) + 1);
        if (result.status === 'open' && result.orderId !== undefined) {
          resting.push(result.orderId);
        }
      }
    };

    const start = performance.now();
    await Promise.all(Array.from({ length: concurrency }, (_, id) => worker(id)));
    const seconds = (performance.now() - start) / 1_000;
    return { seconds, latencies: latencies.sort(), statuses };
  }

  close(): Promise<void> {
    return this.#pool.close();
  }
}

function createOrder(random: () => number, clientOrderId: string) {
  const side = random() < 0.5 ? 'buy' : 'sell';
  const quantity = 1 + Math.floor(random() * 100);
  const kind = random();
  if (kind < 0.1) {
    return { clientOrderId, type: 'market', side, quantity };
  }
  const offset = Math.floor(random() * 100) - 15;
  const price = side === 'buy' ? 10_000 - offset : 10_000 + offset;
  return { clientOrderId, type: kind < 0.25 ? 'ioc' : 'limit', side, price, quantity };
}
