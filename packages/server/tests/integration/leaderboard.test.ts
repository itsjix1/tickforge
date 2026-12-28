import type { AccountProfile, Leaderboard } from '@tickforge/protocol';
import { expect, it } from 'vitest';
import { hashToken } from '../../src/tokens.ts';
import {
  call,
  errorCode,
  openAccount,
  placeOrder,
  type OrderInput,
  type TestAccount,
} from '../support/client.ts';
import { createDatabase, query, readLog } from '../support/database.ts';
import { startTestServer } from '../support/server.ts';

const limit = (
  clientOrderId: string,
  side: 'buy' | 'sell',
  price: number,
  quantity: number,
): OrderInput => ({ clientOrderId, type: 'limit', side, price, quantity });

const profileOf = async (url: string, { token }: TestAccount) =>
  (await call(url, 'GET', '/v1/account/profile', { token })).body as AccountProfile;
const leaderboardOf = async (url: string, account?: TestAccount) =>
  (await call(url, 'GET', '/v1/leaderboard', account && { token: account.token }))
    .body as Leaderboard;

it('ranks people and bots separately by their return and shows nothing private', async () => {
  const databaseUrl = await createDatabase();
  const env = { DEMO_CASH: '1000', DEMO_ASSET: '10' };
  const first = await startTestServer(databaseUrl, env);
  const { url } = first;
  const [seller, buyer, bot, idle] = [
    await openAccount(url),
    await openAccount(url),
    await openAccount(url),
    await openAccount(url),
  ];
  const season = {
    number: 1,
    startedAt: expect.any(Number) as number,
    endsAt: null,
    commandsLeft: null,
  };
  expect(await leaderboardOf(url)).toEqual({
    season,
    price: null,
    people: [],
    bots: [],
    you: null,
  });
  expect((await profileOf(url, buyer)).opening.price).toBeNull();

  const declare = () => call(url, 'POST', '/v1/account/bot', { token: bot.token });
  expect((await declare()).body).toMatchObject({ kind: 'bot' });
  expect((await declare()).status).toBe(200);
  const declarations = (await readLog(databaseUrl)).filter((e) => e.command.type === 'declareBot');
  expect(declarations).toHaveLength(1);

  // Everybody starts at 100, the price of the first trade: 1000 + 10 * 100 = 2000.
  await placeOrder(url, seller, limit('a', 'sell', 100, 5));
  await placeOrder(url, buyer, limit('a', 'buy', 100, 5));
  await placeOrder(url, bot, limit('a', 'sell', 200, 1));
  await placeOrder(url, buyer, limit('b', 'buy', 200, 1));
  const late = await openAccount(url);
  expect((await profileOf(url, late)).opening).toMatchObject({ price: 200, referencePrice: 100 });
  await new Promise((resolve) => setTimeout(resolve, 1_100));

  const names = {
    seller: (await profileOf(url, seller)).name,
    buyer: (await profileOf(url, buyer)).name,
    bot: (await profileOf(url, bot)).name,
  };
  const expected = {
    season,
    // One unit at 200 does not change what everybody's assets are worth.
    price: 100,
    people: [
      // 1500 in cash and 5 assets, then 300 in cash and 16 assets.
      { rank: 1, name: names.seller, returnBps: 0 },
      { rank: 2, name: names.buyer, returnBps: -500 },
    ],
    bots: [{ rank: 1, name: names.bot, returnBps: 500 }],
  };
  expect(await leaderboardOf(url)).toEqual({ ...expected, you: null });
  expect((await leaderboardOf(url, seller)).you).toEqual({ ...expected.people[0], kind: 'person' });
  expect((await leaderboardOf(url, bot)).you).toEqual({ ...expected.bots[0], kind: 'bot' });
  expect((await leaderboardOf(url, idle)).you).toBeNull();
  const refused = await call(url, 'GET', '/v1/leaderboard', { token: `tf_${'a'.repeat(43)}` });
  expect([refused.status, errorCode(refused)]).toEqual([401, 'UNAUTHORIZED']);

  const profile = await profileOf(url, bot);
  await first.close();
  const second = await startTestServer(databaseUrl, env);
  expect(await leaderboardOf(second.url)).toEqual({ ...expected, you: null });
  expect(await profileOf(second.url, bot)).toEqual(profile);
});

it('reads logs from before profiles existed', async () => {
  const databaseUrl = await createDatabase();
  await (await startTestServer(databaseUrl)).close();
  const token = `tf_${'b'.repeat(43)}`;
  const rows = [
    { type: 'createAccount', cash: 1_000, asset: 10, tokenHash: hashToken(token) },
    {
      type: 'placeOrder',
      accountId: 1,
      clientOrderId: 'old',
      orderType: 'limit',
      side: 'buy',
      price: 5,
      quantity: 2,
    },
  ];
  for (const [index, payload] of rows.entries()) {
    await query(databaseUrl, 'INSERT INTO command_log VALUES ($1, 1, $2, $3)', [
      index + 1,
      1_700_000_000_000,
      payload,
    ]);
  }
  const { url } = await startTestServer(databaseUrl);
  const account = { accountId: 1, token };
  expect(await profileOf(url, account)).toEqual({
    accountId: 1,
    name: expect.stringMatching(/^\w+ \w+ \d{3}$/) as string,
    kind: 'person',
    opening: {
      cash: 1_000,
      asset: 10,
      price: null,
      referencePrice: null,
      timestamp: 1_700_000_000_000,
    },
  });
  const { body } = await call(url, 'POST', '/v1/account/bot', { token });
  expect(body).toMatchObject({ kind: 'bot' });
});
