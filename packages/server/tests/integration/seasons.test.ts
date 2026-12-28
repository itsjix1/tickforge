import { readFileSync } from 'node:fs';
import { StreamClient } from '@tickforge/client';
import type { AccountProfile, FinishedSeason, Leaderboard, Seasons } from '@tickforge/protocol';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { seasonEnd } from '../../src/seasons.ts';
import {
  call,
  cancelOrder,
  errorCode,
  expectSameState,
  openAccount,
  orderIdOf,
  placeOrder,
  waitUntil,
  type OrderInput,
  type TestAccount,
} from '../support/client.ts';
import { createDatabase, query, readLog, readSeasons, replayLog } from '../support/database.ts';
import { DatabaseProxy } from '../support/proxy.ts';
import { startTestServer } from '../support/server.ts';
import { StreamProbe } from '../support/stream.ts';

const limit = (
  clientOrderId: string,
  side: 'buy' | 'sell',
  quantity: number,
  season?: number,
): OrderInput => ({
  clientOrderId,
  type: 'limit',
  side,
  price: 100,
  quantity,
  ...(season !== undefined && { season }),
});

const get = async <Result>(url: string, path: string, account?: TestAccount) =>
  (await call(url, 'GET', path, account === undefined ? {} : { token: account.token }))
    .body as Result;
const seasonOf = async (url: string) => (await get<Seasons>(url, '/v1/seasons')).current;

const waitForSeason = (url: string, number: number) =>
  waitUntil(`season ${number} has begun`, async () => {
    const { status, body } = await call(url, 'GET', '/v1/seasons');
    return status === 200 && (body as Seasons).current.number === number;
  });

const waitForDeletion = (databaseUrl: string) =>
  waitUntil('the old log is gone', async () => {
    const last = (await readSeasons(databaseUrl)).at(-1)?.lastSequence ?? 0;
    return (await readLog(databaseUrl)).every(({ sequence }) => sequence > last);
  });

afterEach(() => {
  vi.useRealTimers();
});

/** Seven commands: two people and a bot, two orders that trade and one that waits. */
async function playSeason(url: string) {
  const seller = await openAccount(url);
  const buyer = await openAccount(url);
  const bot = await openAccount(url);
  expect((await call(url, 'POST', '/v1/account/bot', { token: bot.token })).status).toBe(200);
  await placeOrder(url, seller, limit('a', 'sell', 5));
  const waiting = await placeOrder(url, seller, limit('b', 'sell', 3));
  const accounts = [seller, buyer, bot];
  const before = await Promise.all(
    accounts.map((account) => get<AccountProfile>(url, '/v1/account/profile', account)),
  );
  const finish = () => placeOrder(url, buyer, limit('a', 'buy', 5));
  return { seller, buyer, accounts, before, finish, waitingId: orderIdOf(waiting) };
}

describe('a season that ends by the size of its log', () => {
  it('resets the market, but keeps accounts and the final leaderboard', async () => {
    const databaseUrl = await createDatabase();
    const { url } = await startTestServer(databaseUrl, { SEASON_MAX_COMMANDS: '7' });
    expect(await seasonOf(url)).toMatchObject({ number: 1, endsAt: null, commandsLeft: 7 });
    const { seller, buyer, accounts, before, finish, waitingId } = await playSeason(url);
    expect(await seasonOf(url)).toMatchObject({ number: 1, commandsLeft: 1 });
    expect((await finish()).status).toBe(201);
    await waitForSeason(url, 2);

    for (const [index, account] of accounts.entries()) {
      const old = before[index] ?? expect.fail();
      const profile = await get<AccountProfile>(url, '/v1/account/profile', account);
      expect(profile).toMatchObject({
        accountId: old.accountId,
        name: old.name,
        kind: old.kind,
        opening: { cash: old.opening.cash, asset: old.opening.asset, referencePrice: null },
      });
      expect(await get(url, '/v1/account', account)).toEqual({
        accountId: old.accountId,
        cash: { available: old.opening.cash, reserved: 0 },
        asset: { available: old.opening.asset, reserved: 0 },
      });
      expect(await get(url, '/v1/orders', account)).toEqual({ orders: [] });
    }
    expect(before.map((profile) => profile.kind)).toEqual(['person', 'person', 'bot']);
    expect(await get(url, '/v1/book')).toEqual({ bids: [], asks: [] });
    expect(await get(url, '/v1/trades')).toEqual({ trades: [] });
    expect(await get<Leaderboard>(url, '/v1/leaderboard', buyer)).toMatchObject({
      season: { number: 2, commandsLeft: 7 },
      people: [],
      you: null,
    });

    const { finished } = await get<Seasons>(url, '/v1/seasons');
    expect(finished.map(({ number }) => number)).toEqual([1]);
    const result = await get<FinishedSeason>(url, '/v1/seasons/1');
    expect(result).toMatchObject({ number: 1, price: 100, bots: [] });
    expect(result.people.map((entry) => entry.name).sort()).toEqual(
      [before[0]?.name, before[1]?.name].sort(),
    );
    expect(JSON.stringify(result)).not.toMatch(/accountId|token|lastSequence/);
    expect((await call(url, 'GET', '/v1/seasons/2')).status).toBe(404);
    expect((await call(url, 'GET', '/v1/seasons/x')).status).toBe(400);

    // IDs continue, so an old order ID cannot name an order of the new season.
    expect(errorCode(await cancelOrder(url, seller, waitingId))).toBe('ORDER_NOT_FOUND');
    const next = await placeOrder(url, seller, limit('a', 'sell', 1));
    expect(next.status).toBe(201);
    expect(orderIdOf(next)).toBeGreaterThan(waitingId);

    await waitForDeletion(databaseUrl);
    await expectSameState(url, accounts, (await replayLog(databaseUrl)).state);
  });

  it('looks the same after a restart and goes on for several seasons', async () => {
    const databaseUrl = await createDatabase();
    const env = { SEASON_MAX_COMMANDS: '7' };
    const first = await startTestServer(databaseUrl, env);
    const { seller, accounts, before, finish } = await playSeason(first.url);
    await finish();
    await waitForSeason(first.url, 2);
    await placeOrder(first.url, seller, limit('x', 'sell', 2));
    const seasons = await get<Seasons>(first.url, '/v1/seasons');
    const result = await get<FinishedSeason>(first.url, '/v1/seasons/1');
    await first.close();

    const second = await startTestServer(databaseUrl, env);
    expect(await get(second.url, '/v1/seasons')).toEqual(seasons);
    expect(await get(second.url, '/v1/seasons/1')).toEqual(result);
    await expectSameState(second.url, accounts, (await replayLog(databaseUrl)).state);

    for (let season = 2; season <= 5; season += 1) {
      for (let count = 0; (await seasonOf(second.url)).number === season; count += 1) {
        await placeOrder(second.url, seller, limit(`s${season}-${count}`, 'sell', 1));
      }
    }
    const profile = await get<AccountProfile>(second.url, '/v1/account/profile', seller);
    expect(profile.name).toBe(before[0]?.name);
    expect((await readSeasons(databaseUrl)).map(({ number }) => number)).toEqual([1, 2, 3, 4, 5]);
    await waitForDeletion(databaseUrl);
  });

  it('refuses an order that was meant for the old season', async () => {
    const databaseUrl = await createDatabase();
    const { url } = await startTestServer(databaseUrl, { SEASON_MAX_COMMANDS: '2' });
    const account = await openAccount(url);
    const order = limit('late', 'sell', 1, 1);
    expect((await placeOrder(url, account, order)).status).toBe(201);
    await waitForSeason(url, 2);

    const retry = await placeOrder(url, account, order);
    expect([retry.status, errorCode(retry)]).toEqual([409, 'SEASON_ENDED']);
    expect(await get(url, '/v1/orders', account)).toEqual({ orders: [] });
    expect((await placeOrder(url, account, { ...order, season: 2 })).status).toBe(201);
  });

  it('tells connected clients, which then see only the new season', async () => {
    const databaseUrl = await createDatabase();
    const { url } = await startTestServer(databaseUrl, { SEASON_MAX_COMMANDS: '7' });
    const { buyer, finish } = await playSeason(url);
    const probe = await StreamProbe.open(url);
    expect(await probe.waitFor('hello')).toMatchObject({ season: { number: 1, commandsLeft: 1 } });

    const seen: string[] = [];
    const client = new StreamClient({
      baseUrl: url,
      token: buyer.token,
      channels: [{ channel: 'book' }, { channel: 'trades' }, { channel: 'account' }],
      minBackoffMs: 20,
      handlers: {
        onSeason: ({ season, isNew }) => seen.push(`season ${season.number} ${isNew}`),
        onAccount: (_state, { isInitial }) => seen.push(`account ${isInitial}`),
      },
    });
    onTestFinished(() => {
      client.close();
    });
    client.start();
    await waitUntil('the client is ready', () => client.accountState !== null);
    await finish();
    await waitUntil('the new season arrives', () => seen.at(-1) === 'account true' && seen.length > 2);

    expect(await probe.waitForClose()).toBe(1012);
    expect(seen[0]).toBe('season 1 false');
    expect(seen).toContain('season 2 true');
    expect(client.accountState?.account.cash.reserved).toBe(0);
    expect([client.book.bids, client.book.asks]).toEqual([[], []]);
  });
});

describe('a season that ends by time', () => {
  const HOUR = 3_600_000;
  const env = { SEASON_LENGTH_MINUTES: '60' };

  it('ends without any command', async () => {
    const databaseUrl = await createDatabase();
    const start = Date.UTC(2030, 0, 1, 12, 10);
    vi.useFakeTimers({ toFake: ['Date'], now: start });
    const { url } = await startTestServer(databaseUrl, env);
    const account = await openAccount(url);
    const endsAt = Date.UTC(2030, 0, 1, 13);
    expect(await seasonOf(url)).toEqual({ number: 1, startedAt: start, endsAt, commandsLeft: null });

    vi.setSystemTime(endsAt - 200);
    await placeOrder(url, account, limit('a', 'sell', 1));
    // The next check waits in real time, so look at the clock again soon.
    vi.setSystemTime(endsAt - 1);
    expect((await seasonOf(url)).number).toBe(1);
    vi.setSystemTime(endsAt);
    await placeOrder(url, account, limit('b', 'sell', 1));
    await waitForSeason(url, 2);
    expect(await seasonOf(url)).toMatchObject({ startedAt: endsAt, endsAt: endsAt + HOUR });
    expect(await get(url, '/v1/orders', account)).toEqual({ orders: [] });
  });

  it('ends by a timer while nobody is there', async () => {
    const databaseUrl = await createDatabase();
    const endsAt = Date.UTC(2030, 0, 1, 13);
    vi.useFakeTimers({ toFake: ['Date'], now: endsAt - 40 * 60_000 });
    const first = await startTestServer(databaseUrl, env);
    await openAccount(first.url);
    await first.close();
    vi.setSystemTime(endsAt - 300);
    const { url } = await startTestServer(databaseUrl, env);
    vi.setSystemTime(endsAt);
    await waitForSeason(url, 2);
  });

  it('also ends a log of version 1 that is older than a season', async () => {
    const databaseUrl = await createDatabase();
    await (await startTestServer(databaseUrl)).close();
    const golden = JSON.parse(
      readFileSync(new URL('../fixtures/log-version-1.json', import.meta.url), 'utf8'),
    ) as { rows: [number, object][] };
    await query(
      databaseUrl,
      `INSERT INTO command_log SELECT ordinality, 1, time, payload
       FROM unnest($1::bigint[], $2::jsonb[]) WITH ORDINALITY AS t(time, payload, ordinality)`,
      [golden.rows.map(([time]) => time), golden.rows.map(([, payload]) => JSON.stringify(payload))],
    );
    const old = (await replayLog(databaseUrl)).state;
    const { url } = await startTestServer(databaseUrl, env);
    await waitForSeason(url, 2);
    await waitForDeletion(databaseUrl);

    const { state } = await replayLog(databaseUrl);
    const names = (from: typeof state) =>
      [...from.accounts()].map(({ profile, tokenHash }) => [
        profile.accountId,
        profile.name,
        profile.kind,
        tokenHash,
      ]);
    expect(names(state)).toEqual(names(old));
    expect(names(state).length).toBeGreaterThan(2);
    const result = await get<FinishedSeason>(url, '/v1/seasons/1');
    expect(result.startedAt).toBe(golden.rows[0]?.[0]);
    expect(result.price).toBe(old.referencePrice);
  });

  it('gives a season that begins shortly before an end more time', () => {
    const start = Date.UTC(2030, 0, 1, 12, 50);
    expect(seasonEnd(start, HOUR)).toBe(Date.UTC(2030, 0, 1, 14));
  });
});

describe('the database', () => {
  it('protects the current season and the results of all others', async () => {
    const databaseUrl = await createDatabase();
    const { url } = await startTestServer(databaseUrl, { SEASON_MAX_COMMANDS: '2' });
    const account = await openAccount(url);
    await placeOrder(url, account, limit('a', 'sell', 1));
    await waitForSeason(url, 2);
    await waitForDeletion(databaseUrl);

    for (const statement of [
      'DELETE FROM command_log',
      'TRUNCATE command_log',
      'UPDATE command_log SET version = 1',
      'DELETE FROM finished_seasons',
      'TRUNCATE finished_seasons',
      'UPDATE finished_seasons SET last_sequence = 100',
    ]) {
      await expect(query(databaseUrl, statement), statement).rejects.toThrow('append-only');
    }
    expect(await readLog(databaseUrl)).toHaveLength(1);
  });
});

describe('a connection to the database that breaks during a reset', () => {
  /** Loses the connection at the COMMIT, before or after PostgreSQL has seen it. */
  async function breakAtCommit(when: 'before' | 'after') {
    const databaseUrl = await createDatabase();
    const proxy = await DatabaseProxy.start(databaseUrl);
    const { url } = await startTestServer(proxy.url, { SEASON_MAX_COMMANDS: '2' });
    const account = await openAccount(url);
    let isCommitting = false;
    proxy.onData = (direction, data) => {
      isCommitting ||= direction === 'request' && data.includes('COMMIT');
      if (isCommitting && (when === 'before' || direction === 'response')) {
        proxy.onData = null;
        proxy.cut();
        return false;
      }
      return true;
    };
    await placeOrder(url, account, limit('a', 'sell', 1));
    await waitUntil('the connection was cut', () => isCommitting);
    return { databaseUrl, url, account };
  }

  it('continues with the new season if it had been committed', async () => {
    const { databaseUrl, url, account } = await breakAtCommit('after');
    await waitForSeason(url, 2);
    expect(await get(url, '/v1/orders', account)).toEqual({ orders: [] });
    await waitForDeletion(databaseUrl);
    expect(await readSeasons(databaseUrl)).toHaveLength(1);
  });

  it('returns to the old season otherwise, and ends it later', async () => {
    const { databaseUrl, url, account } = await breakAtCommit('before');
    await waitForSeason(url, 1);
    expect(await readSeasons(databaseUrl)).toEqual([]);
    expect((await get<{ orders: object[] }>(url, '/v1/orders', account)).orders).toHaveLength(1);
    await expectSameState(url, [account], (await replayLog(databaseUrl)).state);
    // The old season stays usable until the next attempt.
    expect((await placeOrder(url, account, limit('b', 'sell', 1))).status).toBe(201);
    await waitForSeason(url, 2);
    expect(await readSeasons(databaseUrl)).toHaveLength(1);
  });
});
