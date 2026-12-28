import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test as base, type Page } from '@playwright/test';
import { Client } from 'pg';
import { findFreePort, startPostgres, type LocalPostgres } from '../../../server/dev/postgres.ts';
import { startServerProcess, type ServerProcess } from '../../../server/dev/server-process.ts';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

const SERVER_ENV = { DEMO_CASH: '100000000', DEMO_ASSET: '10000', LOG_LEVEL: 'info' };

/** A server with its own empty database, on a port that survives a restart. */
export class Market {
  readonly databaseUrl: string;
  readonly port: string;
  #server: ServerProcess | null = null;

  constructor(databaseUrl: string, port: number) {
    this.databaseUrl = databaseUrl;
    this.port = String(port);
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(env: Readonly<Record<string, string>> = {}): Promise<void> {
    this.#server = await startServerProcess(this.databaseUrl, {
      ...SERVER_ENV,
      PORT: this.port,
      ...env,
    });
  }

  /** Ends the server without any warning, like a crash. */
  async kill(): Promise<void> {
    await this.#server?.kill();
    this.#server = null;
  }

  async stop(): Promise<void> {
    await this.#server?.stop();
    this.#server = null;
  }

  async query(text: string, values: unknown[] = []): Promise<unknown[]> {
    const client = new Client(this.databaseUrl);
    await client.connect();
    try {
      return (await client.query<Record<string, unknown>>(text, values)).rows;
    } finally {
      await client.end();
    }
  }

  async request<Result>(method: string, resource: string, token?: string, body?: unknown) {
    const response = await fetch(this.url + resource, {
      method,
      headers: {
        ...(token !== undefined && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw new Error(`${method} ${resource}: ${response.status} ${await response.text()}`);
    }
    return (await response.json()) as Result;
  }

  /** An account that trades through the API, as the counterparty of a page. */
  async openTrader(): Promise<Trader> {
    const { token } = await this.request<{ token: string }>('POST', '/v1/accounts');
    let count = 0;
    return {
      token,
      limit: (side, price, quantity) =>
        this.request('POST', '/v1/orders', token, {
          clientOrderId: `api-${(count += 1)}`,
          type: 'limit',
          side,
          price,
          quantity,
        }),
    };
  }
}

export interface Trader {
  readonly token: string;
  limit(side: 'buy' | 'sell', price: number, quantity: number): Promise<{ orderId: number }>;
}

/** Runs the trading bots of the demo. Returns a function that stops them. */
export async function startBots(url: string): Promise<() => Promise<void>> {
  const directory = await mkdtemp(path('../../../../.data/e2e-bots-'));
  const child = spawn(
    process.execPath,
    ['--conditions=@tickforge/source', path('../../../bots/src/main.ts')],
    {
      env: {
        ...process.env,
        TICKFORGE_URL: url,
        BOT_TOKEN_FILE: join(directory, 'tokens.json'),
        BOT_ACTIVITY: '3',
      },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  );
  const exited = once(child, 'exit');
  return async () => {
    child.send('stop');
    await exited;
    await rm(directory, { recursive: true });
  };
}

/**
 * Writes a log as if two bots had traded for the last hours, so that the chart
 * has something to show. The market must be stopped.
 */
export async function writeHistory(market: Market, minutes: number): Promise<void> {
  const end = Date.now();
  let seed = 7;
  const random = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  const rows: { time: number; payload: unknown }[] = [];
  const start = end - minutes * 60_000;
  for (const name of ['a', 'b']) {
    rows.push({
      time: start,
      payload: {
        type: 'createAccount',
        cash: 100_000_000,
        asset: 10_000,
        tokenHash: createHash('sha256').update(name + randomBytes(16).toString('hex')).digest('hex'),
      },
    });
  }
  rows.push({ time: start, payload: { type: 'declareBot', accountId: 1 } });
  rows.push({ time: start, payload: { type: 'declareBot', accountId: 2 } });
  let price = 10_040;
  for (let time = start + 5_000; time < end - 1_000; time += 6_000 + random() * 12_000) {
    price += Math.round((random() - 0.5) * 22 + (10_000 - price) * 0.02);
    const quantity = 1 + Math.floor(random() ** 3 * 60);
    const isBuy = random() < 0.5;
    for (const accountId of [1, 2]) {
      rows.push({
        time: Math.round(time),
        payload: {
          type: 'placeOrder',
          accountId,
          clientOrderId: `h-${rows.length}`,
          orderType: 'limit',
          side: (accountId === 1) === isBuy ? 'buy' : 'sell',
          price,
          quantity,
        },
      });
    }
  }
  await market.query(
    `INSERT INTO command_log
     SELECT ordinality, 1, time, payload
     FROM unnest($1::bigint[], $2::jsonb[]) WITH ORDINALITY AS t(time, payload, ordinality)`,
    [rows.map((row) => row.time), rows.map((row) => JSON.stringify(row.payload))],
  );
}

/** Problems that no assertion looks for: script errors and blocked resources. */
export function watchForErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    // Requests fail on purpose while a server is down.
    if (message.type() === 'error' && !/Failed to load resource|WebSocket/.test(message.text())) {
      errors.push(message.text());
    }
  });
  return errors;
}

/** Opens an account through the welcome screen and ends the tour. */
export async function joinMarket(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.getByRole('button', { name: 'Start with a demo account' }).click();
  await page.getByRole('button', { name: 'Skip tour' }).click();
}

export const test = base.extend<{ market: Market }, { postgres: LocalPostgres }>({
  /** Also fails if the page logs an error, for example for a blocked resource. */
  page: async ({ page }, use) => {
    const errors = watchForErrors(page);
    await use(page);
    expect(errors).toEqual([]);
  },
  postgres: [
    // eslint-disable-next-line no-empty-pattern -- The runner requires a pattern.
    async ({}, use) => {
      const postgres = await startPostgres();
      await use(postgres);
      await postgres.stop();
    },
    { scope: 'worker', timeout: 60_000 },
  ],
  market: async ({ postgres }, use) => {
    const databaseUrl = await postgres.createDatabase(`e2e_${randomBytes(8).toString('hex')}`);
    const market = new Market(databaseUrl, await findFreePort());
    await market.start();
    await use(market);
    await market.stop();
  },
});

export { expect };
