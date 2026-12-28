import { connect } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.ts';
import {
  call,
  cancelOrder,
  errorCode,
  openAccount,
  orderIdOf,
  placeOrder,
  type OrderInput,
  type TestAccount,
} from '../support/client.ts';
import { createDatabase, query, readLog } from '../support/database.ts';
import { launchTestServer, startTestServer, type TestServer } from '../support/server.ts';

const limit = (
  clientOrderId: string,
  side: 'buy' | 'sell',
  price: number,
  quantity: number,
): OrderInput => ({ clientOrderId, type: 'limit', side, price, quantity });

let server: TestServer;
let databaseUrl: string;

const useFreshServer = () => {
  beforeEach(async () => {
    databaseUrl = await createDatabase();
    server = await startTestServer(databaseUrl);
  });
};

describe('accounts', () => {
  useFreshServer();

  it('opens a funded account and returns its token once', async () => {
    const { status, headers, body } = await call(server.url, 'POST', '/v1/accounts');
    const { token, ...account } = body as { token: string };

    expect(status).toBe(201);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(token).toMatch(/^tf_[\w-]{43}$/);
    expect(account).toEqual({
      accountId: 1,
      cash: { available: 1_000_000, reserved: 0 },
      asset: { available: 10_000, reserved: 0 },
    });
    expect((await call(server.url, 'GET', '/v1/account', { token })).body).toEqual(account);
  });

  it('stores and logs only a hash of the token', async () => {
    const account = await openAccount(server.url);
    await placeOrder(server.url, account, limit('a', 'buy', 1, 1));
    await call(server.url, 'GET', `/v1/missing?token=${account.token}`, account);
    await call(server.url, 'GET', `/v1/account?token=${account.token}`, account);

    const secret = account.token.slice(3);
    const rows = await query<{ row: string }>(
      databaseUrl,
      'SELECT payload::text AS row FROM command_log',
    );
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(rows[0]?.row).toMatch(/"tokenHash": "[0-9a-f]{64}"/);
    expect(server.log()).toContain('Ready');
    expect(server.log()).not.toContain(secret);
  });

  it.each([
    ['no header', undefined],
    ['an unknown token', `Bearer tf_${'a'.repeat(43)}`],
    ['another scheme', 'Basic dXNlcjpwYXNz'],
    ['an empty token', 'Bearer '],
  ])('answers 401 with %s', async (_name, authorization) => {
    for (const [method, path] of [
      ['GET', '/v1/account'],
      ['GET', '/v1/orders'],
      ['POST', '/v1/orders'],
      ['DELETE', '/v1/orders/1'],
    ] as const) {
      const response = await fetch(server.url + path, {
        method,
        ...(authorization !== undefined && { headers: { authorization } }),
      });
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('Bearer');
      expect(await response.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
    }
  });
});

describe('an account with a token of the client', () => {
  useFreshServer();
  const own = `tf_${'a'.repeat(43)}`;

  it('is opened once, however often the client asks', async () => {
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => call(server.url, 'POST', '/v1/accounts', { token: own })),
    );
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 200, 200, 200, 201]);
    const [first] = replies;
    for (const { status, headers, body } of replies) {
      expect(body).toEqual({ ...(first?.body as object), token: own });
      expect(headers.get('idempotent-replay')).toBe(status === 200 ? 'true' : null);
      expect(headers.get('cache-control')).toBe('no-store');
    }
    const { accountId } = first?.body as TestAccount;
    const { body } = await call(server.url, 'GET', '/v1/account', { token: own });
    expect(body).toMatchObject({ accountId });
    // Somebody else gets the next number, so nothing else was opened.
    expect((await openAccount(server.url)).accountId).toBe(accountId + 1);
  });

  it.each(['tf_short', 'hunter2', `tf_${'a'.repeat(44)}`, `tf_${'!'.repeat(43)}`])(
    'is not opened with the token %s',
    async (token) => {
      const reply = await call(server.url, 'POST', '/v1/accounts', { token });
      expect([reply.status, errorCode(reply)]).toEqual([400, 'VALIDATION_ERROR']);
      expect(JSON.stringify(reply.body)).not.toContain(token);
    },
  );
});

describe('orders', () => {
  useFreshServer();

  it('matches orders of two accounts and settles both', async () => {
    const seller = await openAccount(server.url);
    const buyer = await openAccount(server.url);
    const ask = await placeOrder(server.url, seller, limit('ask', 'sell', 90, 10));
    const bid = await placeOrder(server.url, buyer, limit('bid', 'buy', 100, 4));

    expect([ask.status, bid.status]).toEqual([201, 201]);
    expect(bid.body).toEqual({
      orderId: 4,
      clientOrderId: 'bid',
      type: 'limit',
      side: 'buy',
      price: 100,
      quantity: 4,
      status: 'filled',
      filledQuantity: 4,
      fills: [{ tradeId: 1, price: 90, quantity: 4 }],
    });
    expect((await call(server.url, 'GET', '/v1/account', buyer)).body).toMatchObject({
      cash: { available: 1_000_000 - 360, reserved: 0 },
      asset: { available: 10_004, reserved: 0 },
    });
    expect((await call(server.url, 'GET', '/v1/orders', seller)).body).toEqual({
      orders: [
        {
          orderId: orderIdOf(ask),
          clientOrderId: 'ask',
          side: 'sell',
          price: 90,
          quantity: 10,
          remainingQuantity: 6,
        },
      ],
    });
    expect((await call(server.url, 'GET', '/v1/book')).body).toEqual({
      bids: [],
      asks: [{ price: 90, quantity: 6, orderCount: 1 }],
    });
    const { trades } = (await call(server.url, 'GET', '/v1/trades')).body as {
      trades: { timestamp: number }[];
    };
    expect(trades).toMatchObject([{ tradeId: 1, price: 90, quantity: 4, takerSide: 'buy' }]);
    expect(Math.abs(Date.now() - (trades[0]?.timestamp ?? 0))).toBeLessThan(60_000);
  });

  it('accepts market and IOC orders and reports the unfilled remainder', async () => {
    const account = await openAccount(server.url);
    const seller = await openAccount(server.url);
    await placeOrder(server.url, seller, limit('ask', 'sell', 10, 3));
    const ioc = { clientOrderId: 'ioc', type: 'ioc', side: 'buy', price: 10, quantity: 2 } as const;
    const market = { clientOrderId: 'm', type: 'market', side: 'buy', quantity: 5 } as const;

    expect((await placeOrder(server.url, account, ioc)).body).toMatchObject({ status: 'filled' });
    expect((await placeOrder(server.url, account, market)).body).toMatchObject({
      status: 'cancelled',
      price: null,
      filledQuantity: 1,
    });
  });

  it('refuses orders the account cannot pay for', async () => {
    const account = await openAccount(server.url);
    const buy = await placeOrder(server.url, account, limit('a', 'buy', 1_000_001, 1));
    const sell = await placeOrder(server.url, account, limit('b', 'sell', 1, 10_001));
    const huge = await placeOrder(
      server.url,
      account,
      limit('c', 'buy', 1_000_000_000, 500_000_000),
    );

    expect([buy.status, errorCode(buy)]).toEqual([422, 'INSUFFICIENT_CASH']);
    expect([sell.status, errorCode(sell)]).toEqual([422, 'INSUFFICIENT_ASSET']);
    expect([huge.status, errorCode(huge)]).toEqual([422, 'NOTIONAL_TOO_LARGE']);
  });

  it('lets only the owner cancel an order', async () => {
    const owner = await openAccount(server.url);
    const other = await openAccount(server.url);
    const orderId = orderIdOf(await placeOrder(server.url, owner, limit('a', 'buy', 10, 5)));

    const foreign = await cancelOrder(server.url, other, orderId);
    expect([foreign.status, errorCode(foreign)]).toEqual([404, 'ORDER_NOT_FOUND']);

    const own = await cancelOrder(server.url, owner, orderId);
    expect([own.status, own.body]).toEqual([200, { orderId, cancelledQuantity: 5 }]);

    const repeated = await cancelOrder(server.url, owner, orderId);
    expect([repeated.status, errorCode(repeated)]).toEqual([409, 'ORDER_NOT_OPEN']);
  });

  it('pages through open orders', async () => {
    const account = await openAccount(server.url);
    for (const id of ['a', 'b', 'c']) {
      await placeOrder(server.url, account, limit(id, 'buy', 1, 1));
    }
    const page = async (search: string) => {
      const { body } = await call(server.url, 'GET', `/v1/orders?${search}`, account);
      return (body as { orders: { orderId: number }[] }).orders.map((order) => order.orderId);
    };
    expect(await page('limit=2')).toEqual([2, 3]);
    expect(await page('limit=2&after=3')).toEqual([4]);
  });
});

describe('input validation', () => {
  // Invalid input changes nothing, so these tests can share a server.
  beforeAll(async () => {
    databaseUrl = await createDatabase();
    server = await launchTestServer(databaseUrl);
  });
  afterAll(() => server.close());

  const valid = limit('a', 'buy', 5, 5);

  it.each([
    ['a missing field', { ...valid, quantity: undefined }],
    ['an unknown field', { ...valid, extra: 1 }],
    ['a numeric string', { ...valid, quantity: '5' }],
    ['a fraction', { ...valid, price: 1.5 }],
    ['zero', { ...valid, quantity: 0 }],
    ['a price above the limit', { ...valid, price: 1_000_000_001 }],
    ['a quantity above the limit', { ...valid, quantity: 500_000_001 }],
    ['an unknown side', { ...valid, side: 'hold' }],
    ['an unknown type', { ...valid, type: 'stop' }],
    ['a bad client order ID', { ...valid, clientOrderId: 'no spaces' }],
    ['a limit order without price', { ...valid, price: undefined }],
    ['a market order with price', { ...valid, type: 'market' }],
    ['a null price', { ...valid, price: null }],
    ['an array', [valid]],
    ['null', null],
  ])('answers 400 to %s and logs nothing', async (_name, body) => {
    const { token } = await openAccount(server.url);
    const before = await readLog(databaseUrl);
    const reply = await call(server.url, 'POST', '/v1/orders', { token, body });
    expect([reply.status, errorCode(reply)]).toEqual([400, 'VALIDATION_ERROR']);
    expect(await readLog(databaseUrl)).toEqual(before);
  });

  it.each([
    '/v1/book?levels=0',
    '/v1/book?levels=101',
    '/v1/book?levels=ten',
    '/v1/book?levels=1&levels=2',
    '/v1/book?depth=5',
    '/v1/trades?limit=1001',
    '/v1/orders?limit=-1',
    '/v1/orders?after=1.5',
    '/v1/account?x=1',
  ])('answers 400 to GET %s', async (path) => {
    const reply = await call(server.url, 'GET', path, await openAccount(server.url));
    expect([reply.status, errorCode(reply)]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it.each(['abc', '-1', '1.5', '9999999999999999', '12345678901234567'])(
    'answers 400 to cancelling order %s',
    async (orderId) => {
      const { token } = await openAccount(server.url);
      const reply = await call(server.url, 'DELETE', `/v1/orders/${orderId}`, { token });
      expect([reply.status, errorCode(reply)]).toEqual([400, 'VALIDATION_ERROR']);
    },
  );

  it('uses one error format for every kind of bad request', async () => {
    const { token } = await openAccount(server.url);
    const post = async (contentType: string, body: string) => {
      const response = await fetch(`${server.url}/v1/orders`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': contentType },
        body,
      });
      return [response.status, await response.json()];
    };
    const error = (code: string) => ({ error: { code, message: expect.any(String) as string } });

    expect(await post('application/json', '{')).toEqual([400, error('BAD_REQUEST')]);
    expect(await post('text/plain', 'hello')).toEqual([415, error('UNSUPPORTED_MEDIA_TYPE')]);
    expect(await post('application/json', JSON.stringify('x'.repeat(5_000)))).toEqual([
      413,
      error('PAYLOAD_TOO_LARGE'),
    ]);
    const missing = await call(server.url, 'GET', '/nowhere');
    expect([missing.status, missing.body]).toEqual([404, error('NOT_FOUND')]);
    const badPath = await call(server.url, 'GET', '/v1/%zz');
    expect([badPath.status, badPath.body]).toEqual([400, error('BAD_REQUEST')]);
  });

  it('answers malformed HTTP in the same format', async () => {
    const { hostname, port } = new URL(server.url);
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(port), hostname, () => socket.write('NONSENSE\r\n\r\n'));
      let text = '';
      socket.on('data', (chunk) => (text += chunk.toString()));
      socket.on('end', () => {
        resolve(text);
      });
      socket.on('error', reject);
    });
    expect(answer).toMatch(/^HTTP\/1\.1 400 /);
    expect(answer).toContain('{"error":{"code":"BAD_REQUEST"');
  });
});

it('hides the details of internal errors and logs them without secrets', async () => {
  const lines: string[] = [];
  const app = createApp('trace', { write: (line) => lines.push(line) });
  app.get('/broken', () => {
    throw new Error('Internal detail');
  });
  const response = await app.inject({
    url: '/broken?token=secret-1',
    headers: { authorization: 'Bearer secret-2' },
  });

  expect(response.statusCode).toBe(500);
  expect(response.json()).toEqual({
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' },
  });
  expect(lines.join('')).toContain('Internal detail');
  expect(lines.join('')).toContain('"path":"/broken"');
  expect(lines.join('')).not.toContain('secret-');
});
