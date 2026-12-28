import { describe, expect, it } from 'vitest';
import type { AccountProfile, FinishedSeason, Seasons } from '@tickforge/protocol';
import type { ServerState } from '../../src/state.ts';
import {
  call,
  expectSameState,
  openAccount,
  orderIdOf,
  placeOrder,
  waitUntil,
  type OrderInput,
  type Reply,
  type TestAccount,
} from '../support/client.ts';
import { startServerProcess } from '../support/child.ts';
import { createDatabase, readLog, readSeasons, replayLog } from '../support/database.ts';
import { DatabaseProxy } from '../support/proxy.ts';

const order = (clientOrderId: string, side: 'buy' | 'sell', quantity: number): OrderInput => ({
  clientOrderId,
  type: 'limit',
  side,
  price: 100,
  quantity,
});

const profileOf = async (url: string, { token }: TestAccount) =>
  (await call(url, 'GET', '/v1/account/profile', { token })).body as AccountProfile;

/** Every statement of a reset in order, and the season that a crash there leads to. */
const STATEMENTS = [
  { text: 'BEGIN', before: 'old', after: 'old' },
  { text: 'INSERT INTO finished_seasons', before: 'old', after: 'old' },
  { text: 'append', before: 'old', after: 'old' },
  { text: 'COMMIT', before: 'old', after: 'new' },
  { text: 'delete', before: 'new', after: 'new' },
] as const;

const POINTS = STATEMENTS.flatMap(({ text, before, after }, index) => [
  { point: `before ${text}`, index, moment: 'before', season: before } as const,
  { point: `after ${text}`, index, moment: 'after', season: after } as const,
]);

describe('a server that is killed while it resets the market', () => {
  it.each(POINTS)('has the $season season if it dies $point', async ({ index, moment, season }) => {
    const databaseUrl = await createDatabase();
    const proxy = await DatabaseProxy.start(databaseUrl);
    const first = await startServerProcess(proxy.url, { SEASON_MAX_COMMANDS: '6' });
    const accounts = [await openAccount(first.url), await openAccount(first.url)];
    const [seller, buyer] = accounts as [TestAccount, TestAccount];
    await placeOrder(first.url, seller, order('a', 'sell', 5));
    await placeOrder(first.url, buyer, order('a', 'buy', 2));
    await placeOrder(first.url, seller, order('b', 'sell', 4));
    const names = [await profileOf(first.url, seller), await profileOf(first.url, buyer)].map(
      (profile) => profile.name,
    );

    let statement = -1;
    let killed: Promise<void> | null = null;
    proxy.onData = (direction, data) => {
      if (killed !== null) {
        return false;
      }
      if (direction === 'request' && (statement >= 0 || data.includes('BEGIN'))) {
        statement += 1;
        expect(data.toString('latin1')).toContain(STATEMENTS[statement]?.text);
      }
      const isPoint = statement === index && (moment === 'before') === (direction === 'request');
      if (isPoint) {
        killed = first.kill();
      }
      return !isPoint;
    };
    // The last command of the season. Its answer may be lost as well.
    const last = placeOrder(first.url, buyer, order('b', 'buy', 1)).catch(() => null);
    await waitUntil('the server was killed', () => killed !== null);
    await (killed as Promise<void> | null);
    await last;

    // Also waits until PostgreSQL has noticed the end of the connection.
    const second = await startServerProcess(databaseUrl);
    const { state, results } = await replayLog(databaseUrl);
    const seasons = await readSeasons(databaseUrl);
    await expectSameState(second.url, accounts, state);
    expect([await profileOf(second.url, seller), await profileOf(second.url, buyer)]).toMatchObject(
      names.map((name) => ({ name })),
    );
    if (season === 'old') {
      expect(seasons).toEqual([]);
      expect(results).toHaveLength(6);
      expect(state.exchange.lastTradeId).toBe(2);
    } else {
      expect(seasons).toMatchObject([{ number: 1, lastSequence: 6, lastTradeId: 2, price: 100 }]);
      expect(seasons[0]?.people.map(({ name }) => name).sort()).toEqual(names.toSorted());
      expect(results.map(({ entry }) => entry.command.type)).toEqual([
        'restoreAccount',
        'restoreAccount',
      ]);
      expect(state.exchange.recentTrades(10)).toEqual([]);
      await waitUntil('the old log is gone', async () => (await readLog(databaseUrl)).length === 2);
      const { body } = await call(second.url, 'GET', '/v1/seasons/1');
      expect((body as FinishedSeason).people).toEqual(seasons[0]?.people);
    }
    expect(await second.stop()).toBe(0);

    // With the limit in place, an old season ends right after the start.
    const third = await startServerProcess(databaseUrl, { SEASON_MAX_COMMANDS: '6' });
    await waitUntil('there is a second season', async () => {
      const { status, body } = await call(third.url, 'GET', '/v1/seasons');
      return status === 200 && (body as Seasons).current.number === 2;
    });
    expect(await third.stop()).toBe(0);
  });
});

/** Everything that would be wrong if entries of two seasons were mixed. */
function expectWholeSeason(state: ServerState, accounts: readonly TestAccount[]): void {
  const known = new Set([...state.accounts()].map(({ profile }) => profile.accountId));
  expect(accounts.filter(({ accountId }) => !known.has(accountId))).toEqual([]);
  const { accounts: views, cashSupply, assetSupply } = state.exchange.snapshot();
  const [first] = state.accounts();
  const { cash, asset } = first?.profile.opening ?? expect.fail();
  expect([cashSupply, assetSupply]).toEqual([known.size * cash, known.size * asset]);
  const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  expect(total(views.flatMap((view) => [view.cash.available, view.cash.reserved]))).toBe(cashSupply);
  expect(total(views.flatMap((view) => [view.asset.available, view.asset.reserved]))).toBe(
    assetSupply,
  );
}

it('mixes no seasons when killed at random points between many resets', async () => {
  const databaseUrl = await createDatabase();
  const env = { SEASON_MAX_COMMANDS: '60' };
  const accounts: TestAccount[] = [];
  const answered: { readonly key: string; readonly reply: Reply }[] = [];
  let server = await startServerProcess(databaseUrl, env);
  for (let i = 0; i < 6; i += 1) {
    accounts.push(await openAccount(server.url));
  }
  const names = await Promise.all(accounts.map((account) => profileOf(server.url, account)));

  const load = async (url: string, worker: string) => {
    for (let count = 0; ; count += 1) {
      const account = accounts[Math.floor(Math.random() * 6)] ?? expect.fail();
      const side = Math.random() < 0.5 ? 'buy' : 'sell';
      const id = `${worker}-${count}`;
      const reply = await placeOrder(url, account, order(id, side, 1 + (count % 5)));
      if (reply.status === 201) {
        answered.push({ key: `${account.accountId}/${id}`, reply });
      } else {
        expect(reply.status).toBe(503);
      }
      if (Math.random() < 0.01) {
        const opened = await call(url, 'POST', '/v1/accounts');
        if (opened.status === 201) {
          accounts.push(opened.body as TestAccount);
        }
      }
    }
  };

  let endedSeasons = 0;
  for (let round = 1; round <= 8; round += 1) {
    const { url } = server;
    const workers = Array.from({ length: 12 }, (_, index) =>
      expect(load(url, `r${round}w${index}`)).rejects.toThrow('fetch failed'),
    );
    // At least one reset in every round, however slow the computer is.
    await waitUntil('another season has begun', async () => {
      const { status, body } = await call(url, 'GET', '/v1/seasons');
      return status === 200 && (body as Seasons).current.number > endedSeasons + 1;
    });
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 400));
    await server.kill();
    await Promise.all(workers);

    // Without the limit, the state cannot change before it is compared.
    server = await startServerProcess(databaseUrl);
    const seasons = await readSeasons(databaseUrl);
    expect(seasons.map(({ number }) => number)).toEqual(seasons.map((_, index) => index + 1));
    const { state, results } = await replayLog(databaseUrl);
    expectWholeSeason(state, accounts);
    await expectSameState(server.url, accounts, state);
    const inLog = new Map<string, number>(
      results.flatMap(({ entry: { command, sequence } }) =>
        command.type === 'placeOrder'
          ? [[`${command.accountId}/${command.clientOrderId}`, sequence] as const]
          : [],
      ),
    );
    const lastEnd = seasons.at(-1)?.lastSequence ?? 0;
    for (const { key, reply } of answered) {
      const orderId = orderIdOf(reply);
      expect(inLog.get(key)).toBe(orderId > lastEnd ? orderId : undefined);
    }
    endedSeasons = seasons.length;
    await server.stop();
    server = await startServerProcess(databaseUrl, env);
  }

  expect(endedSeasons).toBeGreaterThanOrEqual(8);
  const after = await Promise.all(names.map((_, i) => profileOf(server.url, accounts[i] ?? expect.fail())));
  expect(after.map(({ name }) => name)).toEqual(names.map(({ name }) => name));
  expect(await server.stop()).toBe(0);
  console.info(`Season crash test: 8 kills, ${endedSeasons} seasons, ${answered.length} orders`);
}, 180_000);
