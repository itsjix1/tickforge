import { describe, expect, it } from 'vitest';
import {
  call,
  cancelOrder,
  errorCode,
  expectSameState,
  openAccount,
  orderIdOf,
  placeOrder,
  type OrderInput,
} from '../support/client.ts';
import { startServerProcess } from '../support/child.ts';
import { createDatabase, query, readLog, replayLog } from '../support/database.ts';
import { startTestServer } from '../support/server.ts';

const order: OrderInput = {
  clientOrderId: 'first',
  type: 'limit',
  side: 'buy',
  price: 10,
  quantity: 5,
};

describe('idempotency', () => {
  it('returns the original result, also after a restart and after a cancel', async () => {
    const databaseUrl = await createDatabase();
    const before = await startTestServer(databaseUrl);
    const account = await openAccount(before.url);
    const original = await placeOrder(before.url, account, order);
    const poor = { ...order, clientOrderId: 'poor', price: 1_000_000 };
    const refused = await placeOrder(before.url, account, poor);
    expect([original.status, refused.status]).toEqual([201, 422]);
    expect(original.headers.has('idempotent-replay')).toBe(false);

    const retry = await placeOrder(before.url, account, order);
    expect([retry.status, retry.body]).toEqual([201, original.body]);
    expect(retry.headers.get('idempotent-replay')).toBe('true');
    await cancelOrder(before.url, account, orderIdOf(original));
    await before.close();

    const after = await startTestServer(databaseUrl);
    for (const [input, expected] of [
      [order, original],
      [poor, refused],
    ] as const) {
      const late = await placeOrder(after.url, account, input);
      expect([late.status, late.body]).toEqual([expected.status, expected.body]);
      expect(late.headers.get('idempotent-replay')).toBe('true');
    }
    expect(await readLog(databaseUrl)).toHaveLength(4);
  });

  it.each([
    { type: 'ioc' as const },
    { side: 'sell' as const },
    { price: 11 },
    { quantity: 6 },
  ])('reports a conflict when the order differs in %j', async (change) => {
    const databaseUrl = await createDatabase();
    const { url } = await startTestServer(databaseUrl);
    const account = await openAccount(url);
    await placeOrder(url, account, order);

    const conflict = await placeOrder(url, account, { ...order, ...change });

    expect([conflict.status, errorCode(conflict)]).toEqual([409, 'CLIENT_ORDER_ID_CONFLICT']);
    expect(await readLog(databaseUrl)).toHaveLength(2);
  });

  it('executes concurrent copies of an order once', async () => {
    const databaseUrl = await createDatabase();
    const { url } = await startTestServer(databaseUrl);
    const account = await openAccount(url);
    const other = await openAccount(url);

    const replies = await Promise.all([
      ...Array.from({ length: 50 }, () => placeOrder(url, account, order)),
      placeOrder(url, other, order),
    ]);

    const own = replies.slice(0, 50);
    expect(new Set(own.map((reply) => JSON.stringify(reply.body))).size).toBe(1);
    expect(own.filter((reply) => !reply.headers.has('idempotent-replay'))).toHaveLength(1);
    expect(replies.map((reply) => reply.status)).toEqual(Array(51).fill(201));
    expect(await readLog(databaseUrl)).toHaveLength(4);
  });
});

describe('command log', () => {
  it('batches concurrent commands and matches a clean replay without a restart', async () => {
    const databaseUrl = await createDatabase();
    const { url } = await startTestServer(databaseUrl);
    const accounts = await Promise.all(Array.from({ length: 5 }, () => openAccount(url)));

    let next = 0;
    const worker = async () => {
      for (let index = next++; index < 1_000; index = next++) {
        const account = accounts[index % accounts.length] ?? expect.fail();
        const reply = await placeOrder(url, account, {
          clientOrderId: `order-${index}`,
          type: index % 7 === 0 ? 'ioc' : 'limit',
          side: index % 2 === 0 ? 'buy' : 'sell',
          price: 100 + ((index * 7) % 11),
          quantity: 1 + (index % 9),
        });
        expect(reply.status).toBe(201);
        if (index % 5 === 0) {
          await cancelOrder(url, account, orderIdOf(reply));
        }
      }
    };
    await Promise.all(Array.from({ length: 50 }, worker));

    const { state, results } = await replayLog(databaseUrl);
    expect(results).toHaveLength(5 + 1_000 + 200);
    await expectSameState(url, accounts, state);
    const [counts] = await query<{ transactions: string }>(
      databaseUrl,
      'SELECT count(DISTINCT xmin::text) AS transactions FROM command_log',
    );
    expect(Number(counts?.transactions)).toBeLessThan(results.length / 2);
  });

  it('cannot be changed', async () => {
    const databaseUrl = await createDatabase();
    await openAccount((await startTestServer(databaseUrl)).url);
    for (const statement of [
      'UPDATE command_log SET version = 2',
      'DELETE FROM command_log',
      'TRUNCATE command_log',
    ]) {
      await expect(query(databaseUrl, statement)).rejects.toThrow('append-only');
    }
  });

  it.each([
    ['a gap', 3, 1, '{"type":"cancelOrder","accountId":1,"orderId":1}', 'Expected sequence 2'],
    ['an unknown version', 2, 9, '{"type":"cancelOrder","accountId":1,"orderId":1}', 'version 9'],
    ['a malformed command', 2, 1, '{"type":"cancelOrder"}', 'Invalid accountId'],
  ])('stops startup if it contains %s', async (_name, sequence, version, payload, message) => {
    const databaseUrl = await createDatabase();
    const server = await startTestServer(databaseUrl);
    await openAccount(server.url);
    await server.close();
    await query(databaseUrl, 'INSERT INTO command_log VALUES ($1, $2, 0, $3)', [
      sequence,
      version,
      payload,
    ]);
    await expect(startTestServer(databaseUrl)).rejects.toThrow(message);
  });

  it('rebuilds logs longer than one page', async () => {
    const databaseUrl = await createDatabase();
    await (await startTestServer(databaseUrl)).close();
    await query(
      databaseUrl,
      `INSERT INTO command_log
       SELECT n, 1, n, jsonb_build_object(
         'type', 'createAccount', 'cash', n, 'asset', 1, 'tokenHash', n::text)
       FROM generate_series(1, 10001) AS n`,
    );
    const { url } = await startTestServer(databaseUrl);
    expect((await call(url, 'GET', '/health')).body).toMatchObject({
      status: 'ok',
      lastSequence: 10_001,
    });
  });
});

describe('migrations', () => {
  it('are recorded once', async () => {
    const databaseUrl = await createDatabase();
    await (await startTestServer(databaseUrl)).close();
    await (await startTestServer(databaseUrl)).close();
    expect(await query(databaseUrl, 'SELECT version, name FROM schema_migrations')).toEqual([
      { version: 1, name: '0001_command_log.sql' },
      { version: 2, name: '0002_seasons.sql' },
    ]);
  });

  it.each([
    [`UPDATE schema_migrations SET checksum = 'x' WHERE version = 1`, 'was changed'],
    [`INSERT INTO schema_migrations VALUES (3, 'future', 'x')`, 'newer than this server'],
  ])('stop startup after %s', async (statement, message) => {
    const databaseUrl = await createDatabase();
    await (await startTestServer(databaseUrl)).close();
    await query(databaseUrl, statement);
    await expect(startTestServer(databaseUrl)).rejects.toThrow(message);
  });
});

describe('writer lock', () => {
  it('admits one server at a time', async () => {
    const databaseUrl = await createDatabase();
    const first = await startTestServer(databaseUrl);
    await expect(startTestServer(databaseUrl, { LOCK_TIMEOUT_MS: '200' })).rejects.toThrow(
      'Another server instance',
    );

    const waiting = startTestServer(databaseUrl);
    await first.close();
    expect((await call((await waiting).url, 'GET', '/health')).status).toBe(200);
  });
});

describe('server process', () => {
  it('stops cleanly on request and keeps its state', async () => {
    const databaseUrl = await createDatabase();
    const first = await startServerProcess(databaseUrl);
    const account = await openAccount(first.url);
    const { body } = await placeOrder(first.url, account, order);
    expect(await first.stop()).toBe(0);

    const second = await startServerProcess(databaseUrl);
    expect(second.recovery.commands).toBe(2);
    expect((await placeOrder(second.url, account, order)).body).toEqual(body);
    expect(await second.stop()).toBe(0);
  });

  it('exits with an error if it cannot reach the database', async () => {
    await expect(
      startServerProcess('postgresql://user:hunter2@127.0.0.1:1/none'),
    ).rejects.toThrow(/exited with code 1: Fatal: .*ECONNREFUSED/);
  });
});
