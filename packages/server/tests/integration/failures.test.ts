import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import {
  call,
  errorCode,
  expectSameState,
  openAccount,
  placeOrder,
  waitUntil,
  waitUntilHealthy,
  type OrderInput,
} from '../support/client.ts';
import { createDatabase, query, readLog, replayLog } from '../support/database.ts';
import { DatabaseProxy } from '../support/proxy.ts';
import { startTestServer } from '../support/server.ts';

const order: OrderInput = {
  clientOrderId: 'uncertain',
  type: 'limit',
  side: 'buy',
  price: 10,
  quantity: 5,
};

async function setup(env: Record<string, string> = {}) {
  const databaseUrl = await createDatabase();
  const proxy = await DatabaseProxy.start(databaseUrl);
  const server = await startTestServer(proxy.url, env);
  const account = await openAccount(server.url);
  const logLength = async () => (await readLog(databaseUrl)).length;
  return { databaseUrl, proxy, server, url: server.url, account, logLength };
}

const bookOf = async (url: string) => (await call(url, 'GET', '/v1/book')).body;
const EMPTY_BOOK = { bids: [], asks: [] };

it('neither applies nor answers a command before its commit is confirmed', async () => {
  const { proxy, url, account, logLength } = await setup();
  proxy.holdResponses();
  let answered = false;
  const pending = placeOrder(url, account, order).finally(() => {
    answered = true;
  });
  await waitUntil('the command is in the log', async () => (await logLength()) === 2);
  await sleep(200);

  expect(answered).toBe(false);
  expect(await bookOf(url)).toEqual(EMPTY_BOOK);

  proxy.release();
  expect((await pending).status).toBe(201);
  expect(await bookOf(url)).not.toEqual(EMPTY_BOOK);
});

it('recovers a commit whose confirmation was lost', async () => {
  const { databaseUrl, proxy, url, account, logLength } = await setup();
  proxy.holdResponses();
  const pending = placeOrder(url, account, order);
  await waitUntil('the command is in the log', async () => (await logLength()) === 2);
  proxy.cut();

  const reply = await pending;
  expect([reply.status, errorCode(reply)]).toEqual([503, 'OUTCOME_UNKNOWN']);
  expect(reply.headers.get('retry-after')).toBe('1');

  await waitUntilHealthy(url);
  const retry = await placeOrder(url, account, order);
  expect([retry.status, retry.headers.get('idempotent-replay')]).toEqual([201, 'true']);
  expect(await logLength()).toBe(2);
  await expectSameState(url, [account], (await replayLog(databaseUrl)).state);
});

it('recovers from a commit that never reached the database', async () => {
  const { databaseUrl, proxy, url, account, logLength } = await setup();
  proxy.holdRequests();
  const pending = placeOrder(url, account, order);
  await sleep(100);
  proxy.cut();
  expect(errorCode(await pending)).toBe('OUTCOME_UNKNOWN');

  await waitUntilHealthy(url);
  expect(await bookOf(url)).toEqual(EMPTY_BOOK);
  const retry = await placeOrder(url, account, order);
  expect([retry.status, retry.headers.get('idempotent-replay')]).toEqual([201, null]);
  expect(await logLength()).toBe(2);
  await expectSameState(url, [account], (await replayLog(databaseUrl)).state);
});

it('waits for a timed out commit to finish before it trusts the log', async () => {
  const { databaseUrl, url, account, logLength } = await setup({ DATABASE_TIMEOUT_MS: '1000' });
  const blocker = new Client(databaseUrl);
  await blocker.connect();
  await blocker.query('BEGIN');
  await blocker.query('LOCK TABLE command_log IN SHARE MODE');

  expect(errorCode(await placeOrder(url, account, order))).toBe('OUTCOME_UNKNOWN');

  // The old session still holds the writer lock while its insert is blocked.
  await sleep(1_500);
  const health = await call(url, 'GET', '/health');
  expect([health.status, health.body]).toEqual([503, { status: 'recovering' }]);
  expect(errorCode(await placeOrder(url, account, order))).toBe('UNAVAILABLE');

  await blocker.query('COMMIT');
  await blocker.end();
  await waitUntilHealthy(url);
  const retry = await placeOrder(url, account, order);
  expect([retry.status, retry.headers.get('idempotent-replay')]).toEqual([201, 'true']);
  expect(await logLength()).toBe(2);
});

it('refuses everything while the database is away and resumes afterwards', async () => {
  const { proxy, url, account } = await setup({ DATABASE_TIMEOUT_MS: '500' });
  proxy.refuseConnections(true);
  proxy.cut();

  // Nothing is wrong until somebody needs the database.
  const { token } = account;
  await sleep(200);
  expect((await call(url, 'GET', '/v1/account', { token })).status).toBe(200);
  for (const reply of [
    await placeOrder(url, account, order),
    await call(url, 'GET', '/v1/account', { token }),
    await call(url, 'GET', '/v1/book'),
    await call(url, 'POST', '/v1/accounts'),
  ]) {
    expect([reply.status, errorCode(reply)]).toEqual([503, 'UNAVAILABLE']);
  }
  expect((await call(url, 'GET', '/health')).status).toBe(503);

  proxy.refuseConnections(false);
  await waitUntilHealthy(url);
  expect((await placeOrder(url, account, order)).status).toBe(201);
});

it('rebuilds its state if another writer got into the log', async () => {
  const { databaseUrl, url, account, logLength } = await setup();
  await query(databaseUrl, 'INSERT INTO command_log VALUES (2, 1, 0, $1)', [
    { type: 'createAccount', cash: 1, asset: 1, tokenHash: 'x' },
  ]);

  expect(errorCode(await placeOrder(url, account, order))).toBe('OUTCOME_UNKNOWN');
  await waitUntilHealthy(url);
  expect((await placeOrder(url, account, order)).body).toMatchObject({ orderId: 3 });
  expect(await logLength()).toBe(3);
});

it('reports a fatal error if the log cannot be replayed during recovery', async () => {
  const { databaseUrl, proxy, server, url } = await setup();
  await query(databaseUrl, `INSERT INTO command_log VALUES (2, 1, 0, '{}')`);
  proxy.cut();
  await call(url, 'POST', '/v1/accounts');
  await waitUntil('the error is reported', () => server.fatalErrors.length === 1);
  expect((await call(url, 'GET', '/health')).body).toEqual({ status: 'failed' });
});

it('answers 503 when the queue is full', async () => {
  const { proxy, url, account, logLength } = await setup({ MAX_QUEUE: '3' });
  proxy.holdResponses();
  const send = (id: number) =>
    placeOrder(url, account, { ...order, clientOrderId: `order-${id}` });
  const accepted: ReturnType<typeof send>[] = [];
  for (const id of [1, 2, 3]) {
    accepted.push(send(id));
    await sleep(50);
  }

  const refused = await send(4);
  expect([refused.status, errorCode(refused)]).toEqual([503, 'QUEUE_FULL']);
  expect(refused.headers.get('retry-after')).toBe('1');

  proxy.release();
  expect((await Promise.all(accepted)).map((reply) => reply.status)).toEqual([201, 201, 201]);
  expect(await logLength()).toBe(4);
  expect((await send(4)).status).toBe(201);
});

it('executes copies of an order once when they share a batch', async () => {
  const { proxy, url, account, logLength } = await setup();
  proxy.holdResponses();
  const first = placeOrder(url, account, { ...order, clientOrderId: 'first' });
  await waitUntil('the first commit is in progress', async () => (await logLength()) === 2);
  // These all wait for that commit and then form the next batch together.
  const copies = Array.from({ length: 10 }, () => placeOrder(url, account, order));
  await sleep(200);
  const different = placeOrder(url, account, { ...order, quantity: 6 });
  await sleep(200);
  proxy.release();

  expect((await first).status).toBe(201);
  const replies = await Promise.all(copies);
  expect(replies.map((reply) => reply.status)).toEqual(Array(10).fill(201));
  expect(new Set(replies.map((reply) => JSON.stringify(reply.body))).size).toBe(1);
  expect(replies.filter((reply) => !reply.headers.has('idempotent-replay'))).toHaveLength(1);
  expect(errorCode(await different)).toBe('CLIENT_ORDER_ID_CONFLICT');
  expect(await logLength()).toBe(3);
});

it('completes accepted commands before it shuts down', async () => {
  const { proxy, server, url, account, logLength } = await setup();
  proxy.holdResponses();
  const accepted = [1, 2, 3, 4, 5].map((id) =>
    placeOrder(url, account, { ...order, clientOrderId: `order-${id}` }),
  );
  await sleep(200);
  const closed = server.close();
  await sleep(200);
  proxy.release();

  expect((await Promise.all(accepted)).map((reply) => reply.status)).toEqual(Array(5).fill(201));
  await closed;
  expect(await logLength()).toBe(6);
  await expect(call(url, 'GET', '/health')).rejects.toThrow();
});
