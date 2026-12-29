import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { CloseCode, type ClientMessage } from '@tickforge/protocol';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { fillSystemBuffers, withAcceptedSocket } from '../support/backpressure.ts';
import {
  call,
  cancelOrder,
  openAccount,
  orderIdOf,
  placeOrder,
  waitUntil,
  waitUntilHealthy,
  type OrderInput,
} from '../support/client.ts';
import { createDatabase, readLog, replayLog } from '../support/database.ts';
import { DatabaseProxy } from '../support/proxy.ts';
import { startTestServer } from '../support/server.ts';
import { expectContinuous, rebuildBook, StreamProbe } from '../support/stream.ts';
import { sendTraffic } from '../support/traffic.ts';

const FAST = { STREAM_BOOK_INTERVAL_MS: '20', STREAM_HEARTBEAT_MS: '200' };

let nextId = 0;
const limit = (side: 'buy' | 'sell', price: number, quantity: number): OrderInput => ({
  clientOrderId: `id-${(nextId += 1)}`,
  type: 'limit',
  side,
  price,
  quantity,
});

describe('public channels', () => {
  it('continue every snapshot without a gap, whenever a client joins', async () => {
    const databaseUrl = await createDatabase();
    const { url } = await startTestServer(databaseUrl, FAST);
    const accounts = await Promise.all([openAccount(url), openAccount(url), openAccount(url)]);

    const traffic = sendTraffic(url, accounts, 1_500, 'load');
    const probes: StreamProbe[] = [];
    for (let i = 0; i < 12; i += 1) {
      const probe = await StreamProbe.open(url);
      await probe.subscribe({ channel: 'book' });
      await probe.subscribe({ channel: 'trades' });
      await probe.subscribe({ channel: 'candles', interval: '1m' });
      probes.push(probe);
      await sleep(15);
    }
    await traffic;
    await sleep(100);

    const { results, state } = await replayLog(databaseUrl);
    const allTrades = results.flatMap(({ outcome }) =>
      outcome.type === 'orderPlaced' ? outcome.executions.map(({ trade }) => trade) : [],
    );
    expect(allTrades.length).toBeGreaterThan(100);
    for (const probe of probes) {
      const { sequences } = await probe.nextHeartbeat();
      for (const channel of ['book', 'trades', 'candles'] as const) {
        expectContinuous(probe.of(channel));
      }
      expect(sequences).toEqual({
        book: probe.of('book').at(-1)?.sequence,
        trades: allTrades.length,
        'candles:1m': allTrades.length,
      });
      expect(rebuildBook(probe.of('book'))).toEqual(state.exchange.depth(100));
      const trades = probe.of('trades').flatMap((message) => message.trades);
      expect(trades).toEqual(allTrades.slice(-trades.length));

      const candles = new Map(
        probe.of('candles').flatMap(({ candles: list }) => list.map((c) => [c.openTime, c])),
      );
      expect([...candles.values()]).toEqual(state.candles['1m'].latest(100));
    }
    // At least one client joined while trades were happening.
    expect(probes.some((probe) => probe.of('trades').length > 2)).toBe(true);
  });

  it('publish nothing before the commit is confirmed', async () => {
    const databaseUrl = await createDatabase();
    const proxy = await DatabaseProxy.start(databaseUrl);
    const { url } = await startTestServer(proxy.url, FAST);
    const account = await openAccount(url);
    const buyer = await openAccount(url);
    await placeOrder(url, account, limit('sell', 10, 5));
    await sleep(50);
    const probe = await (await StreamProbe.open(url)).authenticate(account.token);
    await probe.subscribe({ channel: 'book' });
    await probe.subscribe({ channel: 'trades' });
    await probe.subscribe({ channel: 'account' });
    const count = () => (['book', 'trades', 'account'] as const).map((c) => probe.of(c).length);

    proxy.holdResponses();
    const pending = placeOrder(url, buyer, limit('buy', 10, 2));
    await waitUntil('it is in the log', async () => (await readLog(databaseUrl)).length === 4);
    await sleep(200);
    expect(count()).toEqual([1, 1, 1]);

    proxy.release();
    await pending;
    await waitUntil('all updates arrive', () => count().every((messages) => messages === 2));
  });

  it('combine book changes in one interval but report every trade', async () => {
    const { url } = await startTestServer(await createDatabase(), {
      STREAM_BOOK_INTERVAL_MS: '400',
    });
    const [seller, buyer] = [await openAccount(url), await openAccount(url)];
    await placeOrder(url, seller, limit('sell', 10, 1_000));
    await sleep(500);
    const probe = await StreamProbe.open(url);
    await probe.subscribe({ channel: 'book' });
    await probe.subscribe({ channel: 'trades' });

    const start = Date.now();
    for (let i = 1; i <= 60; i += 1) {
      await placeOrder(url, buyer, limit('buy', 10, i % 7 === 0 ? 2 : 1));
    }
    const intervals = Math.ceil((Date.now() - start) / 400);
    await sleep(500);

    const trades = probe.of('trades').flatMap((message) => message.trades);
    expect(trades.map((trade) => trade.tradeId)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    expect(trades.filter((trade) => trade.quantity === 2)).toHaveLength(8);
    const updates = probe.of('book').length - 1;
    expect(updates).toBeGreaterThan(0);
    expect(updates).toBeLessThanOrEqual(intervals + 1);
    expect(rebuildBook(probe.of('book')).asks).toEqual([{ price: 10, quantity: 932, orderCount: 1 }]);
  });

  it('send a new snapshot when a client subscribes again', async () => {
    const { url } = await startTestServer(await createDatabase(), FAST);
    const probe = await (await StreamProbe.open(url)).subscribe({ channel: 'book' });
    await placeOrder(url, await openAccount(url), limit('buy', 5, 5));
    await waitUntil('the update arrives', () => probe.of('book').length === 2);
    await probe.subscribe({ channel: 'book' });
    expect(probe.of('book').at(-1)).toEqual({
      type: 'snapshot',
      channel: 'book',
      sequence: 1,
      bids: [{ price: 5, quantity: 5, orderCount: 1 }],
      asks: [],
    });

    probe.send({ type: 'unsubscribe', channel: 'book' });
    await probe.waitFor('unsubscribed');
    await placeOrder(url, await openAccount(url), limit('buy', 6, 5));
    await probe.nextHeartbeat();
    expect(probe.of('book')).toHaveLength(3);
  });
});

describe('account channel', () => {
  it('sends orders, fills and balances to their owner only', async () => {
    const databaseUrl = await createDatabase();
    const { url } = await startTestServer(databaseUrl, FAST);
    const [alice, bob, eve] = await Promise.all([
      openAccount(url),
      openAccount(url),
      openAccount(url),
    ]);
    const watch = async (token: string) =>
      (await (await StreamProbe.open(url)).authenticate(token)).subscribe({ channel: 'account' });
    const probes = await Promise.all([alice, bob, eve].map(({ token }) => watch(token)));
    const [aliceProbe, bobProbe, eveProbe] = probes as [StreamProbe, StreamProbe, StreamProbe];
    const anonymous = await (await StreamProbe.open(url)).subscribe({ channel: 'trades' });

    const ask = orderIdOf(await placeOrder(url, alice, limit('sell', 10, 5)));
    const bid = orderIdOf(await placeOrder(url, bob, limit('buy', 12, 2)));
    await cancelOrder(url, alice, ask);
    // With only two accounts, many orders that would match are self-trades.
    await sendTraffic(url, [alice, bob], 1_000, 'mixed');
    await Promise.all(probes.map((probe) => probe.nextHeartbeat()));

    const { state } = await replayLog(databaseUrl);
    for (const [probe, { accountId }] of [
      [aliceProbe, alice],
      [bobProbe, bob],
    ] as const) {
      const messages = probe.of('account');
      expectContinuous(messages);
      expect(messages.every((message) => message.account.accountId === accountId)).toBe(true);
      expect(messages.at(-1)?.account).toEqual(state.exchange.account(accountId));

      const updates = messages.flatMap((message) => (message.type === 'update' ? [message] : []));
      const orders = new Map(updates.flatMap((u) => u.orders.map((order) => [order.orderId, order])));
      for (const order of orders.values()) {
        expect(state.exchange.order(order.orderId)).toMatchObject({
          accountId,
          remainingQuantity: order.remainingQuantity,
        });
      }
      const open = [...orders.values()].filter((order) => order.status === 'open');
      expect(open.map((order) => order.orderId).sort((a, b) => a - b)).toEqual(
        state.exchange.openOrders(accountId, 1_000).map((order) => order.orderId),
      );
      const fills = updates.flatMap((update) => update.fills);
      expect(fills.length).toBeGreaterThan(20);
      expect(fills.slice(-100)).toEqual(state.recentFills(accountId).slice(-fills.length));
      for (const fill of fills) {
        expect(state.exchange.order(fill.orderId)?.accountId).toBe(accountId);
      }
      // Filled quantities add up over all messages about an order.
      for (const order of orders.values()) {
        const filled = fills.filter((fill) => fill.orderId === order.orderId);
        expect(filled.reduce((sum, fill) => sum + fill.quantity, 0)).toBe(order.filledQuantity);
      }
    }
    const first = aliceProbe.of('account').slice(1, 4);
    expect(first).toMatchObject([
      { orders: [{ orderId: ask, status: 'open', remainingQuantity: 5 }], fills: [] },
      {
        orders: [{ orderId: ask, status: 'open', filledQuantity: 2, remainingQuantity: 3 }],
        fills: [{ orderId: ask, side: 'sell', price: 10, quantity: 2, role: 'maker' }],
      },
      { orders: [{ orderId: ask, status: 'cancelled', filledQuantity: 2, remainingQuantity: 0 }] },
    ]);
    expect(bobProbe.of('account')[1]).toMatchObject({
      orders: [{ orderId: bid, type: 'limit', status: 'filled', filledQuantity: 2 }],
      fills: [{ orderId: bid, side: 'buy', price: 10, quantity: 2, role: 'taker' }],
    });

    expect(eveProbe.of('account')).toHaveLength(1);
    expect(anonymous.of('account')).toHaveLength(0);
    expect(JSON.stringify(anonymous.messages)).not.toMatch(/accountId|orderId|cash/i);
  });

  it('starts with balances, open orders and recent fills', async () => {
    const databaseUrl = await createDatabase();
    const first = await startTestServer(databaseUrl, FAST);
    const account = await openAccount(first.url);
    await placeOrder(first.url, account, limit('sell', 10, 5));
    await placeOrder(first.url, await openAccount(first.url), limit('buy', 10, 2));
    await first.close();

    const { url } = await startTestServer(databaseUrl, FAST);
    const probe = await (await StreamProbe.open(url)).authenticate(account.token);
    await probe.subscribe({ channel: 'account' });
    expect(probe.of('account')).toMatchObject([
      {
        type: 'snapshot',
        account: { asset: { reserved: 3 } },
        openOrders: [{ price: 10, quantity: 5, remainingQuantity: 3 }],
        hasMoreOrders: false,
        recentFills: [{ tradeId: 1, side: 'sell', role: 'maker' }],
      },
    ]);
  });

  it('needs a valid token in the first message', async () => {
    const { url, log } = await startTestServer(await createDatabase(), FAST);
    const { token } = await openAccount(url);

    const anonymous = await StreamProbe.open(url);
    anonymous.send({ type: 'subscribe', channel: 'account' });
    expect(await anonymous.waitFor('error')).toMatchObject({ code: 'UNAUTHORIZED' });
    anonymous.send({ type: 'auth', token });
    expect(await anonymous.waitForClose()).toBe(CloseCode.INVALID_MESSAGE);

    const stranger = await StreamProbe.open(url);
    stranger.send({ type: 'auth', token: `tf_${'a'.repeat(43)}` });
    expect(await stranger.waitForClose()).toBe(CloseCode.UNAUTHORIZED);

    const member = await (await StreamProbe.open(url)).authenticate(token);
    member.send({ type: 'auth', token });
    expect(await member.waitForClose()).toBe(CloseCode.INVALID_MESSAGE);
    expect(log()).not.toContain(token);
  });
});

/** Sends a raw upgrade request and returns the start of the answer. */
async function upgrade(
  url: string,
  path: string,
  headers: string[],
  host = new URL(url).hostname,
): Promise<string> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), hostname, () => {
      socket.write(
        [`GET ${path} HTTP/1.1`, `Host: ${host}`, 'Connection: Upgrade', ...headers, '', ''].join(
          '\r\n',
        ),
      );
    });
    socket.once('data', (chunk) => {
      resolve(chunk.toString());
      socket.destroy();
    });
    socket.once('error', reject);
  });
}

describe('connections', () => {
  const HANDSHAKE = [
    'Upgrade: websocket',
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
  ];

  it('are accepted without an origin or from an allowed one', async () => {
    const { url } = await startTestServer(await createDatabase(), {
      STREAM_ALLOWED_ORIGINS: 'https://app.example, http://localhost:5173',
    });
    const attempt = (origin?: string) =>
      upgrade(url, '/v1/stream', [
        ...HANDSHAKE,
        ...(origin === undefined ? [] : [`Origin: ${origin}`]),
      ]);
    expect(await attempt()).toMatch(/^HTTP\/1.1 101 /);
    expect(await attempt('https://app.example')).toMatch(/^HTTP\/1.1 101 /);
    expect(await attempt('http://localhost:5173')).toMatch(/^HTTP\/1.1 101 /);
    for (const origin of ['https://evil.example', 'https://app.example.evil', 'null']) {
      expect(await attempt(origin)).toMatch(/^HTTP\/1.1 403 [^]*ORIGIN_NOT_ALLOWED/);
    }
  });

  it('are accepted from pages of the same host, whatever its name', async () => {
    const { url } = await startTestServer(await createDatabase());
    const attempt = (host: string, origin: string) =>
      upgrade(url, '/v1/stream', [...HANDSHAKE, `Origin: ${origin}`], host);
    expect(await attempt('127.0.0.1:3000', 'http://127.0.0.1:3000')).toMatch(/^HTTP\/1.1 101 /);
    // A proxy in front of the server added TLS.
    expect(await attempt('market.example', 'https://market.example')).toMatch(/^HTTP\/1.1 101 /);
    for (const origin of ['http://127.0.0.1:3001', 'http://localhost:3000', 'null']) {
      expect(await attempt('127.0.0.1:3000', origin)).toMatch(/^HTTP\/1.1 403 /);
    }
  });

  it('refuse tokens in the URL and leave other requests to the HTTP API', async () => {
    const { url } = await startTestServer(await createDatabase());
    expect(await upgrade(url, '/v1/stream?token=abc', HANDSHAKE)).toMatch(/^HTTP\/1.1 400 /);
    expect(await upgrade(url, '/v1/other', HANDSHAKE)).toMatch(/^HTTP\/1.1 404 [^]*NOT_FOUND/);
    expect(await upgrade(url, '/health', ['Upgrade: h2c'])).toMatch(/^HTTP\/1.1 200 /);
  });

  it('are limited in number', async () => {
    const { url } = await startTestServer(await createDatabase(), { STREAM_MAX_CONNECTIONS: '2' });
    const first = await StreamProbe.open(url);
    await StreamProbe.open(url);
    expect(await upgrade(url, '/v1/stream', HANDSHAKE)).toMatch(
      /^HTTP\/1.1 503 [^]*TOO_MANY_CONNECTIONS/,
    );
    first.socket.close();
    await first.waitForClose();
    await StreamProbe.open(url);
  });

  it('have a limited number of subscriptions', async () => {
    const { url } = await startTestServer(await createDatabase(), {
      STREAM_MAX_SUBSCRIPTIONS: '2',
    });
    const probe = await StreamProbe.open(url);
    await probe.subscribe({ channel: 'book' });
    await probe.subscribe({ channel: 'trades' });
    await probe.subscribe({ channel: 'book' });
    probe.send({ type: 'subscribe', channel: 'viewers' });
    expect(await probe.waitFor('error')).toMatchObject({ code: 'SUBSCRIPTION_LIMIT' });
    expect(probe.closed).toBeNull();
  });

  it.each([
    ['text that is not JSON', '{'],
    ['an array', '[]'],
    ['an unknown type', '{"type":"order"}'],
    ['an unknown channel', '{"type":"subscribe","channel":"orders"}'],
    ['a missing interval', '{"type":"subscribe","channel":"candles"}'],
    ['an inherited interval', '{"type":"subscribe","channel":"candles","interval":"toString"}'],
    ['an unexpected interval', '{"type":"subscribe","channel":"book","interval":"1m"}'],
    ['an unknown field', '{"type":"subscribe","channel":"book","accountId":1}'],
    ['a viewer flag of the wrong type', '{"type":"subscribe","channel":"book","viewer":"no"}'],
    ['a token of the wrong type', '{"type":"auth","token":1}'],
    ['binary data', Buffer.from('{"type":"subscribe","channel":"book"}')],
  ])('are closed after %s', async (_name, data) => {
    const { url } = await startTestServer(await createDatabase());
    const probe = await StreamProbe.open(url);
    probe.socket.send(data);
    expect(await probe.waitForClose()).toBe(CloseCode.INVALID_MESSAGE);
    expect(await probe.waitFor('error')).toMatchObject({ code: 'INVALID_MESSAGE' });
  });

  it('are closed after a message that is too large and after too many messages', async () => {
    const { url } = await startTestServer(await createDatabase());
    const large = await StreamProbe.open(url);
    large.socket.send('x'.repeat(4_097));
    expect(await large.waitForClose()).toBe(1009);

    const noisy = await StreamProbe.open(url);
    const message: ClientMessage = { type: 'subscribe', channel: 'viewers' };
    for (let i = 0; i < 40; i += 1) {
      noisy.send(message);
    }
    expect(await noisy.waitForClose()).toBe(CloseCode.RATE_LIMITED);
    expect(noisy.of('viewers').length).toBeLessThanOrEqual(31);
  });

  it('are dropped when the client stops answering pings', async () => {
    const { url } = await startTestServer(await createDatabase(), { STREAM_HEARTBEAT_MS: '100' });
    const dead = await StreamProbe.open(url, { autoPong: false });
    const alive = await StreamProbe.open(url);
    expect(await dead.waitForClose()).toBe(1006);
    await alive.nextHeartbeat();
    await alive.nextHeartbeat();
    expect(alive.closed).toBeNull();
  });

  it('are closed with a clear code on recovery and on shutdown', async () => {
    const proxy = await DatabaseProxy.start(await createDatabase());
    const server = await startTestServer(proxy.url);
    const account = await openAccount(server.url);
    const before = await (await StreamProbe.open(server.url)).subscribe({ channel: 'book' });
    proxy.holdResponses();
    const uncertain = placeOrder(server.url, account, limit('buy', 4, 5));
    await sleep(100);
    proxy.cut();
    expect((await uncertain).status).toBe(503);
    expect(await before.waitForClose()).toBe(CloseCode.RESTARTING);

    await waitUntilHealthy(server.url);
    const after = await (await StreamProbe.open(server.url)).subscribe({ channel: 'book' });
    await placeOrder(server.url, account, limit('buy', 5, 5));
    await waitUntil('the update arrives', () => after.of('book').length === 2);
    await server.close();
    expect(await after.waitForClose()).toBe(CloseCode.GOING_AWAY);
  });
});

it('disconnects a slow client without delaying orders or other clients', async () => {
  const { url } = await startTestServer(await createDatabase(), {
    STREAM_BOOK_INTERVAL_MS: '5',
    STREAM_MAX_BUFFER_BYTES: '20000',
    // A paused client answers no pings. It must be dropped for its buffer alone.
    STREAM_HEARTBEAT_MS: '600000',
  });
  const accounts = await Promise.all([openAccount(url), openAccount(url)]);
  const [slow, slowSocket] = await withAcceptedSocket(() => StreamProbe.open(url));
  const fast = await StreamProbe.open(url);
  for (const probe of [slow, fast]) {
    await probe.subscribe({ channel: 'book' });
    await probe.subscribe({ channel: 'trades' });
  }
  slow.socket.pause();
  await fillSystemBuffers(slowSocket);
  expect(slow.closed).toBeNull();

  const durations: number[] = [];
  let round = 0;
  await waitUntil(
    'the slow client is dropped from the viewers',
    async () => {
      round += 1;
      const start = performance.now();
      await sendTraffic(url, accounts, 400, `slow-${round}`);
      durations.push(performance.now() - start);
      const check = await StreamProbe.open(url);
      await check.subscribe({ channel: 'viewers' });
      const [count] = check.of('viewers');
      check.socket.terminate();
      return count?.viewers === 1;
    },
    50_000,
  );
  slow.socket.resume();

  expect(await slow.waitForClose()).toBe(CloseCode.SLOW_CONSUMER);
  expect(slow.closed?.reason).toBe('Client reads too slowly');
  expectContinuous(slow.of('book'));
  expect(fast.closed).toBeNull();
  expect(fast.socket.readyState).toBe(WebSocket.OPEN);
  await sleep(100);
  expectContinuous(fast.of('book'));
  expectContinuous(fast.of('trades'));
  expect(rebuildBook(fast.of('book'))).toEqual((await call(url, 'GET', '/v1/book?levels=100')).body);
  // No round of traffic had to wait for the blocked connection.
  expect(Math.max(...durations)).toBeLessThan(10_000);
}, 90_000);

it('counts connections on which a person watches market data', async () => {
  const { url } = await startTestServer(await createDatabase(), FAST);
  const observer = await (await StreamProbe.open(url)).subscribe({ channel: 'viewers' });
  const expectViewers = (viewers: number) =>
    waitUntil(`there are ${viewers} viewers`, () => observer.of('viewers').at(-1)?.viewers === viewers);
  await expectViewers(0);

  const person = await (await StreamProbe.open(url)).subscribe({ channel: 'book' });
  await person.subscribe({ channel: 'trades' });
  await expectViewers(1);
  const program = await (await StreamProbe.open(url)).subscribe({ channel: 'book' }, false);
  const second = await (await StreamProbe.open(url)).subscribe({
    channel: 'candles',
    interval: '5m',
  });
  await expectViewers(2);
  await program.subscribe({ channel: 'book' }, true);
  await expectViewers(3);

  person.send({ type: 'unsubscribe', channel: 'book' });
  person.send({ type: 'unsubscribe', channel: 'trades' });
  second.socket.terminate();
  program.socket.close();
  await expectViewers(0);
  expectContinuous(observer.of('viewers'));
});
