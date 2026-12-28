import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { findFreePort } from '../../dev/postgres.ts';
import {
  call,
  cancelOrder,
  errorCode,
  expectSameState,
  openAccount,
  orderIdOf,
  placeOrder,
  waitUntil,
  waitUntilHealthy,
  type OrderInput,
  type TestAccount,
} from '../support/client.ts';
import { createDatabase, query, readLog, replayLog } from '../support/database.ts';
import { DatabaseProxy } from '../support/proxy.ts';
import { launchTestServer, startTestServer, type TestServer } from '../support/server.ts';
import { expectContinuous, StreamProbe } from '../support/stream.ts';

const order = (clientOrderId: string, side: 'buy' | 'sell' = 'buy'): OrderInput => ({
  clientOrderId,
  type: 'limit',
  side,
  price: 100,
  quantity: 5,
});

const SESSIONS = `application_name = 'tickforge' AND datname = current_database()`;

/** Ends the server's sessions like a hosted database that suspends itself. */
const suspend = (databaseUrl: string) =>
  query(databaseUrl, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE ${SESSIONS}`);

const sessionCount = async (databaseUrl: string) =>
  (await query(databaseUrl, `SELECT pid FROM pg_stat_activity WHERE ${SESSIONS}`)).length;

const databaseOf = async (url: string) =>
  ((await call(url, 'GET', '/health')).body as { database?: string }).database;

const waitForSleep = (url: string) =>
  waitUntil('the server is asleep', async () => (await databaseOf(url)) === 'asleep');

/** How each connection began, with the number of commands read from the log. */
const loads = ({ log }: TestServer) =>
  log()
    .split('\n')
    .filter((line) => /"msg":"(Rebuilt|Continued)/.test(line))
    .map((line) => JSON.parse(line) as { msg: string; commands: number })
    .map(({ msg, commands }) => [msg.split(' ', 1)[0], commands]);

async function setup(env: Record<string, string> = {}) {
  const databaseUrl = await createDatabase();
  const server = await startTestServer(databaseUrl, env);
  const account = await openAccount(server.url);
  return { databaseUrl, server, url: server.url, account };
}

describe('an idle connection', () => {
  it('can be closed by the database without anybody noticing', async () => {
    const { databaseUrl, server, url, account } = await setup();
    await placeOrder(url, account, order('a'));
    const viewer = await (await StreamProbe.open(url)).subscribe({ channel: 'book' });

    for (const round of [1, 2]) {
      await suspend(databaseUrl);
      await waitForSleep(url);
      expect((await call(url, 'GET', '/health')).status).toBe(200);
      expect((await call(url, 'GET', '/v1/account', account)).status).toBe(200);
      expect((await call(url, 'GET', '/v1/book')).body).toMatchObject({ bids: [{ price: 100 }] });
      // Nobody trades, so nothing may wake the database up.
      await sleep(1_000);
      expect(await sessionCount(databaseUrl)).toBe(0);

      expect((await placeOrder(url, account, order(`b-${round}`))).status).toBe(201);
      expect(await databaseOf(url)).toBe('connected');
    }

    // The state was compared with the log, but not read again.
    expect(loads(server)).toEqual([['Rebuilt', 0], ['Continued', 0], ['Continued', 0]]);
    await waitUntil('the viewer sees both orders', () => {
      return viewer.of('book').at(-1)?.bids[0]?.quantity === 15;
    });
    expect(viewer.closed).toBeNull();
    expectContinuous(viewer.of('book'));
    expect(server.log()).not.toContain('Lost the command log');
    await expectSameState(url, [account], (await replayLog(databaseUrl)).state);
  });

  it('is closed by the server after a while without commands', async () => {
    const { databaseUrl, url, account } = await setup({ DATABASE_IDLE_MS: '400' });
    for (const id of ['a', 'b', 'c']) {
      expect((await placeOrder(url, account, order(id))).status).toBe(201);
      expect(await sessionCount(databaseUrl)).toBe(1);
      await waitForSleep(url);
      await waitUntil('the session has ended', async () => (await sessionCount(databaseUrl)) === 0);
    }
    // Commands in between keep it open.
    for (let index = 0; index < 6; index += 1) {
      await placeOrder(url, account, order(`busy-${index}`));
      await sleep(150);
      expect(await databaseOf(url)).toBe('connected');
    }
    await expectSameState(url, [account], (await replayLog(databaseUrl)).state);
  });

  it('is ended by PostgreSQL if this computer disappears', async () => {
    const proxy = await DatabaseProxy.start(await createDatabase());
    let requests = '';
    proxy.onData = (direction, data) => {
      requests += direction === 'request' ? data.toString('latin1') : '';
      return true;
    };
    await startTestServer(proxy.url, { DATABASE_IDLE_MS: '240000' });
    // One minute later than the server itself, before anything else is asked.
    const limit = requests.indexOf("set_config('idle_session_timeout'");
    expect(limit).toBeGreaterThan(0);
    expect(requests.indexOf('300000')).toBeGreaterThan(limit);
    expect(requests.indexOf('pg_try_advisory_lock')).toBeGreaterThan(limit);
  });
});

describe('waking up', () => {
  it('lets commands wait and tells the viewers', async () => {
    const databaseUrl = await createDatabase();
    const proxy = await DatabaseProxy.start(databaseUrl);
    const { url } = await startTestServer(proxy.url);
    const account = await openAccount(url);
    const viewer = await (await StreamProbe.open(url)).subscribe({ channel: 'book' });
    proxy.refuseConnections(true);
    proxy.cut();
    await waitForSleep(url);

    const waiting = ['a', 'b', 'c'].map((id) => placeOrder(url, account, order(id)));
    await waitUntil('the viewer is told', () => wakingOf(viewer).length === 1);
    expect(await databaseOf(url)).toBe('waking');
    expect((await call(url, 'GET', '/v1/account', account)).status).toBe(200);
    // Somebody who comes now hears it as well.
    const late = await StreamProbe.open(url);
    await late.waitFor('waking');
    expect(await readLog(databaseUrl)).toHaveLength(1);

    proxy.refuseConnections(false);
    expect((await Promise.all(waiting)).map(({ status }) => status)).toEqual([201, 201, 201]);
    await waitUntil('all are told', () => wakingOf(late).length === 2);
    expect(wakingOf(viewer)).toEqual([true, false]);
    expect(viewer.closed).toBeNull();
    expect(await readLog(databaseUrl)).toHaveLength(4);
  });

  it('catches up if another writer was there in the meantime', async () => {
    const { databaseUrl, server, url, account } = await setup();
    const viewer = await (await StreamProbe.open(url)).subscribe({ channel: 'book' });
    await suspend(databaseUrl);
    await waitForSleep(url);
    const other = await launchTestServer(databaseUrl);
    await placeOrder(other.url, account, order('elsewhere'));
    await other.close();

    const reply = await placeOrder(url, account, order('here'));
    expect([reply.status, orderIdOf(reply)]).toEqual([201, 3]);
    expect(loads(server).at(-1)).toEqual(['Continued', 1]);
    // Its book lacks the other order, so the viewer has to start again.
    expect(await viewer.waitForClose()).toBe(1012);
    await expectSameState(url, [account], (await replayLog(databaseUrl)).state);
  });

  it.each([
    ['is different', `UPDATE command_log SET recorded_at_ms = 1 WHERE sequence = 2`, 201],
    ['is shorter', 'DELETE FROM command_log WHERE sequence = 2', 201],
  ])('does not trust its own state if the log %s', async (_name, change, status) => {
    const { databaseUrl, server, url, account } = await setup();
    await placeOrder(url, account, order('a'));
    await suspend(databaseUrl);
    await waitForSleep(url);
    await query(databaseUrl, 'ALTER TABLE command_log DISABLE TRIGGER USER');
    await query(databaseUrl, change);

    expect((await placeOrder(url, account, order('b'))).status).toBe(status);
    expect(loads(server).at(-1)?.[0]).toBe('Rebuilt');
    await expectSameState(url, [account], (await replayLog(databaseUrl)).state);
  });

  it('completes a waiting command before the server stops', async () => {
    const databaseUrl = await createDatabase();
    const proxy = await DatabaseProxy.start(databaseUrl);
    const server = await launchTestServer(proxy.url);
    const account = await openAccount(server.url);
    proxy.refuseConnections(true);
    proxy.cut();
    await waitForSleep(server.url);
    const waiting = placeOrder(server.url, account, order('a'));
    await sleep(200);
    const closed = server.close();
    await sleep(200);
    proxy.refuseConnections(false);
    expect((await waiting).status).toBe(201);
    await closed;
    expect(await readLog(databaseUrl)).toHaveLength(2);
    expect(await sessionCount(databaseUrl)).toBe(0);
  });
});

const wakingOf = (probe: StreamProbe) =>
  probe.messages.flatMap((message) => (message.type === 'waking' ? [message.isWaking] : []));

it('loses and repeats nothing if connections end while orders are placed', async () => {
  const { databaseUrl, server, url } = await setup({ DATABASE_IDLE_MS: '50' });
  const accounts: TestAccount[] = [];
  for (let index = 0; index < 6; index += 1) {
    accounts.push(await openAccount(url));
  }
  let isDone = false;
  let unknown = 0;
  const cancelled: number[] = [];
  /** Sends the same order until there is a definite answer, like every client. */
  const placeSurely = async (account: TestAccount, input: OrderInput) => {
    for (;;) {
      const reply = await placeOrder(url, account, input);
      if (reply.status !== 503) {
        expect(reply.status).toBe(201);
        return orderIdOf(reply);
      }
      unknown += errorCode(reply) === 'OUTCOME_UNKNOWN' ? 1 : 0;
      await sleep(20);
    }
  };
  const orderIds = await Promise.all([
    ...accounts.flatMap((account, worker) =>
      [0, 1].map(async (lane) => {
        const ids: number[] = [];
        for (let count = 0; !isDone; count += 1) {
          const side = (worker + lane) % 2 === 0 ? 'buy' : 'sell';
          ids.push(await placeSurely(account, order(`${lane}-${count}`, side)));
          if (count % 5 === 0) {
            const id = ids.at(-1) ?? expect.fail();
            if ((await cancelOrder(url, account, id)).status === 200) {
              cancelled.push(id);
            }
            await sleep(Math.random() * 120); // Sometimes long enough to fall asleep.
          }
        }
        return ids;
      }),
    ),
    (async () => {
      for (let round = 0; round < 25; round += 1) {
        await sleep(20 + Math.random() * 150);
        await suspend(databaseUrl);
      }
      isDone = true;
      return [];
    })(),
  ]);

  await waitUntilHealthy(url);
  const { state, results } = await replayLog(databaseUrl);
  const placed = results.flatMap(({ entry }) =>
    entry.command.type === 'placeOrder' ? [entry.sequence] : [],
  );
  expect(placed.toSorted((a, b) => a - b)).toEqual(orderIds.flat().sort((a, b) => a - b));
  const cancels = results.flatMap(({ outcome }) =>
    outcome.type === 'orderCancelled' ? [outcome.cancellation.orderId] : [],
  );
  expect(cancels).toEqual(expect.arrayContaining(cancelled));
  await expectSameState(url, accounts, state);
  // Otherwise no connection ended at an interesting moment.
  expect(unknown).toBeGreaterThan(0);
  expect(loads(server).slice(1).every(([kind]) => kind === 'Continued')).toBe(true);
  expect(server.fatalErrors).toEqual([]);
  console.info(`${placed.length} orders, ${unknown} unknown outcomes, ${loads(server).length} connections`);
});

it('is ready to take over while another instance is still running', async () => {
  const databaseUrl = await createDatabase();
  const first = await launchTestServer(databaseUrl);
  const account = await openAccount(first.url);
  const port = String(await findFreePort());
  const url = `http://127.0.0.1:${port}`;
  const starting = startTestServer(databaseUrl, { PORT: port });
  await waitUntil('it waits', async () => {
    const reply = await call(url, 'GET', '/health').catch(() => null);
    return (reply?.body as { status?: string } | undefined)?.status === 'standby';
  });
  expect((await call(url, 'GET', '/health')).status).toBe(200);
  for (const path of ['/v1/book', '/v1/stream']) {
    const refused = await call(url, 'GET', path);
    expect([refused.status, errorCode(refused)]).toEqual([503, 'UNAVAILABLE']);
  }
  // The first one works until the end.
  expect((await placeOrder(first.url, account, order('a'))).status).toBe(201);
  await first.close();
  await starting;
  expect((await placeOrder(url, account, order('b'))).status).toBe(201);
  expect(await readLog(databaseUrl)).toHaveLength(3);
});

it('gives way to an instance that took over while it was asleep', async () => {
  const databaseUrl = await createDatabase();
  const old = await startTestServer(databaseUrl, {
    DATABASE_IDLE_MS: '200',
    DATABASE_TIMEOUT_MS: '700',
    LOCK_TIMEOUT_MS: '700',
  });
  const account = await openAccount(old.url);
  await waitForSleep(old.url);
  const next = await startTestServer(databaseUrl);
  expect((await placeOrder(next.url, account, order('a'))).status).toBe(201);

  const refused = await placeOrder(old.url, account, order('b'));
  expect([refused.status, errorCode(refused)]).toEqual([503, 'UNAVAILABLE']);
  expect((await call(old.url, 'GET', '/health')).status).toBe(503);
  expect(await readLog(databaseUrl)).toHaveLength(2);
});
