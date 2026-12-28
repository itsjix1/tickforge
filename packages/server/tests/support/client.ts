import { expect } from 'vitest';
import type { ServerState } from '../../src/state.ts';

export interface Reply {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
}

export interface TestAccount {
  readonly accountId: number;
  readonly token: string;
}

export interface OrderInput {
  readonly clientOrderId: string;
  readonly type: 'limit' | 'ioc' | 'market';
  readonly side: 'buy' | 'sell';
  readonly price?: number;
  readonly quantity: number;
  readonly season?: number;
}

export async function call(
  url: string,
  method: string,
  path: string,
  { token, body }: { token?: string; body?: unknown } = {},
): Promise<Reply> {
  const response = await fetch(url + path, {
    method,
    headers: {
      ...(token !== undefined && { authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

export async function openAccount(url: string): Promise<TestAccount> {
  const { status, body } = await call(url, 'POST', '/v1/accounts');
  expect(status).toBe(201);
  return body as TestAccount;
}

export const placeOrder = (url: string, { token }: TestAccount, order: OrderInput) =>
  call(url, 'POST', '/v1/orders', { token, body: order });

export const cancelOrder = (url: string, { token }: TestAccount, orderId: number) =>
  call(url, 'DELETE', `/v1/orders/${orderId}`, { token });

export const errorCode = ({ body }: Reply) =>
  (body as { error?: { code: string } }).error?.code ?? null;

export const orderIdOf = ({ body }: Reply) => (body as { orderId: number }).orderId;

export async function waitUntil(
  description: string,
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting until ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export const waitUntilHealthy = (url: string) =>
  waitUntil('the server is healthy', async () => (await call(url, 'GET', '/health')).status === 200);

/** Compares everything the API shows with an independently rebuilt state. */
export async function expectSameState(
  url: string,
  accounts: readonly TestAccount[],
  { exchange }: ServerState,
): Promise<void> {
  const get = async (path: string, token?: string) =>
    (await call(url, 'GET', path, token === undefined ? {} : { token })).body;

  expect(await get('/health')).toMatchObject({
    status: 'ok',
    lastSequence: exchange.lastSequence,
  });
  expect(await get('/v1/book?levels=100')).toEqual(exchange.depth(100));
  expect(await get('/v1/trades?limit=1000')).toEqual({ trades: exchange.recentTrades(1_000) });
  for (const { accountId, token } of accounts) {
    expect(await get('/v1/account', token)).toEqual(exchange.account(accountId));
    expect(await get('/v1/orders?limit=1000', token)).toEqual({
      orders: exchange.openOrders(accountId, 1_000),
    });
  }
}
