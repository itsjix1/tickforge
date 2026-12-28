import { expect, it } from 'vitest';
import { hashToken } from '../../src/tokens.ts';
import { expectSameState, openAccount, placeOrder } from '../support/client.ts';
import { createDatabase, query, replayLog } from '../support/database.ts';
import { startTestServer } from '../support/server.ts';
import { StreamProbe } from '../support/stream.ts';

it('cancels the rest of an order that meets an own order, and says why', async () => {
  const databaseUrl = await createDatabase();
  const first = await startTestServer(databaseUrl);
  const [own, other] = [await openAccount(first.url), await openAccount(first.url)];
  const probe = await (await StreamProbe.open(first.url)).authenticate(own.token);
  await probe.subscribe({ channel: 'account' });
  await placeOrder(first.url, other, {
    clientOrderId: 'a',
    type: 'limit',
    side: 'sell',
    price: 100,
    quantity: 2,
  });
  const resting = { clientOrderId: 'a', type: 'limit', side: 'sell', price: 101, quantity: 5 } as const;
  await placeOrder(first.url, own, resting);
  const crossing = { ...resting, clientOrderId: 'b', side: 'buy', price: 105 } as const;

  const reply = await placeOrder(first.url, own, crossing);

  expect([reply.status, reply.body]).toEqual([
    201,
    expect.objectContaining({
      status: 'cancelled',
      cancelReason: 'selfTrade',
      filledQuantity: 2,
      fills: [{ tradeId: 1, price: 100, quantity: 2 }],
    }),
  ]);
  const updates = () =>
    probe.of('account').flatMap((message) => (message.type === 'update' ? message.orders : []));
  await expect.poll(() => updates().at(-1)).toMatchObject({
    clientOrderId: 'b',
    status: 'cancelled',
    cancelReason: 'selfTrade',
    remainingQuantity: 0,
  });

  await first.close();
  const second = await startTestServer(databaseUrl);
  const retry = await placeOrder(second.url, own, crossing);
  expect(retry.body).toEqual(reply.body);
});

it('continues a log of version 1 without changing its self-trades', async () => {
  const databaseUrl = await createDatabase();
  await (await startTestServer(databaseUrl)).close();
  const token = `tf_${'c'.repeat(43)}`;
  const order = { type: 'placeOrder', accountId: 1, orderType: 'limit', price: 5, quantity: 2 };
  const rows = [
    { type: 'createAccount', cash: 1_000, asset: 10, tokenHash: hashToken(token) },
    { ...order, clientOrderId: 'old-1', side: 'buy' },
    { ...order, clientOrderId: 'old-2', side: 'sell' },
    { ...order, clientOrderId: 'old-3', side: 'buy' },
  ];
  for (const [index, payload] of rows.entries()) {
    await query(databaseUrl, 'INSERT INTO command_log VALUES ($1, 1, $2, $3)', [
      index + 1,
      1_700_000_000_000,
      payload,
    ]);
  }
  const account = { accountId: 1, token };
  const { url } = await startTestServer(databaseUrl);
  const crossing = { clientOrderId: 'new', type: 'limit', side: 'sell', price: 5, quantity: 2 } as const;
  const { body } = await placeOrder(url, account, crossing);
  expect(body).toMatchObject({ status: 'cancelled', cancelReason: 'selfTrade', fills: [] });

  const { state } = await replayLog(databaseUrl);
  expect(state.exchange.recentTrades(10)).toMatchObject([{ price: 5, quantity: 2 }]);
  await expectSameState(url, [account], state);
  const versions = await query(databaseUrl, 'SELECT version FROM command_log ORDER BY sequence');
  expect(versions).toEqual([1, 1, 1, 1, 2].map((version) => ({ version })));
});
