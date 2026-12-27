import type { Candle, CandleInterval } from '@tickforge/protocol';
import { expect, it } from 'vitest';
import { call, errorCode } from '../support/client.ts';
import { createDatabase, query, readLog } from '../support/database.ts';
import { startTestServer } from '../support/server.ts';

const INTERVALS = { '1m': 60_000, '5m': 300_000, '15m': 900_000 };

async function candlesOf(url: string, interval: CandleInterval, search = '&limit=1000') {
  const { status, body } = await call(url, 'GET', `/v1/candles?interval=${interval}${search}`);
  expect(status).toBe(200);
  return (body as { candles: Candle[] }).candles;
}

it('rebuilds identical candles from the times in the log', async () => {
  const databaseUrl = await createDatabase();
  await (await startTestServer(databaseUrl)).close();
  // One account trades with itself about every 17 seconds for a few hours.
  await query(
    databaseUrl,
    `INSERT INTO command_log
     SELECT 1, 1, 0, '{"type":"createAccount","cash":1000000,"asset":1000000,"tokenHash":"x"}'
     UNION ALL
     SELECT n, 1, 1700000000000 + (n / 2) * 17321, jsonb_build_object(
       'type', 'placeOrder', 'accountId', 1, 'clientOrderId', 'o' || n, 'orderType', 'limit',
       'side', CASE n % 2 WHEN 0 THEN 'sell' ELSE 'buy' END,
       'price', 100 + ((n / 2) * 37) % 23, 'quantity', 1 + (n / 2) % 7)
     FROM generate_series(2, 1601) AS n`,
  );
  const first = await startTestServer(databaseUrl);
  const before = {
    '1m': await candlesOf(first.url, '1m'),
    '5m': await candlesOf(first.url, '5m'),
    '15m': await candlesOf(first.url, '15m'),
  };
  await first.close();
  const second = await startTestServer(databaseUrl);

  const buys = (await readLog(databaseUrl)).flatMap(({ timestamp, command }) =>
    command.type === 'placeOrder' && command.side === 'buy'
      ? [{ timestamp, price: command.price ?? 0, quantity: command.quantity }]
      : [],
  );
  expect(buys).toHaveLength(800);
  for (const interval of ['1m', '5m', '15m'] as const) {
    const after = await candlesOf(second.url, interval);
    expect(after).toEqual(before[interval]);
    const groups = Map.groupBy(buys, ({ timestamp }) => timestamp - (timestamp % INTERVALS[interval]));
    expect(after).toEqual(
      Array.from(groups, ([openTime, group]) => ({
        openTime,
        open: group[0]?.price,
        high: Math.max(...group.map((item) => item.price)),
        low: Math.min(...group.map((item) => item.price)),
        close: group.at(-1)?.price,
        volume: group.reduce((total, item) => total + item.quantity, 0),
        tradeCount: group.length,
      })),
    );
  }

  const all = before['5m'];
  const boundary = all.at(-3)?.openTime ?? 0;
  expect(await candlesOf(second.url, '5m', `&limit=2&before=${boundary}`)).toEqual(all.slice(-5, -3));
});

it.each(['', '?interval=2m', '?interval=1m&limit=0', '?interval=1m&limit=1001', '?interval=1m&x=1'])(
  'answers 400 to /v1/candles%s',
  async (search) => {
    const { url } = await startTestServer(await createDatabase());
    const reply = await call(url, 'GET', `/v1/candles${search}`);
    expect([reply.status, errorCode(reply)]).toEqual([400, 'VALIDATION_ERROR']);
  },
);
