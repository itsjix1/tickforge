import { StreamClient, type StreamStatus } from '@tickforge/client';
import { describe, expect, it, onTestFinished } from 'vitest';
import { WebSocket } from 'ws';
import {
  call,
  cancelOrder,
  errorCode,
  openAccount,
  placeOrder,
  waitUntil,
  type OrderInput,
} from '../support/client.ts';
import { createDatabase, readLog } from '../support/database.ts';
import { startTestServer } from '../support/server.ts';
import { StreamProbe } from '../support/stream.ts';

const order = (clientOrderId: string): OrderInput => ({
  clientOrderId,
  type: 'limit',
  side: 'buy',
  price: 5,
  quantity: 1,
});

async function start(env: Record<string, string>) {
  const databaseUrl = await createDatabase();
  return { databaseUrl, ...(await startTestServer(databaseUrl, env)) };
}

const openFrom = (url: string, forwarded: string) =>
  fetch(`${url}/v1/accounts`, { method: 'POST', headers: { 'x-forwarded-for': forwarded } });

/** Status and headers of the answer to a WebSocket request. */
function tryToConnect(url: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; retryAfter: string | undefined; socket: WebSocket }>(
    (resolve) => {
      const socket = new WebSocket(`${url.replace('http', 'ws')}/v1/stream`, { headers });
      onTestFinished(() => {
        socket.terminate();
      });
      socket.on('error', () => undefined);
      socket.on('open', () => {
        resolve({ status: 101, retryAfter: undefined, socket });
      });
      socket.on('unexpected-response', (_request, response) => {
        resolve({
          status: response.statusCode ?? 0,
          retryAfter: response.headers['retry-after'],
          socket,
        });
        response.destroy();
      });
    },
  );
}

describe('HTTP limits', () => {
  it('allow only a few new accounts per address and execute nothing beyond', async () => {
    const { url, databaseUrl } = await start({ RATE_LIMIT_NEW_ACCOUNTS_PER_IP: '3' });
    const first = await openAccount(url);
    await openAccount(url);
    await openAccount(url);
    const refused = await call(url, 'POST', '/v1/accounts');
    expect([refused.status, errorCode(refused)]).toEqual([429, 'TOO_MANY_ACCOUNTS']);
    const seconds = Number(refused.headers.get('retry-after'));
    expect(seconds).toBeGreaterThan(1_100);
    expect(seconds).toBeLessThanOrEqual(1_200);
    expect(await readLog(databaseUrl)).toHaveLength(3);
    // Everything else still works.
    expect((await placeOrder(url, first, order('a'))).status).toBe(201);
  });

  it('count the requests of each account alone', async () => {
    const { url, databaseUrl } = await start({ RATE_LIMIT_REQUESTS_PER_ACCOUNT: '5' });
    const [busy, calm] = [await openAccount(url), await openAccount(url)];
    const replies = await Promise.all(
      Array.from({ length: 9 }, (_, index) => placeOrder(url, busy, order(`o-${index}`))),
    );
    expect(replies.filter(({ status }) => status === 201)).toHaveLength(5);
    const refused = replies.filter(({ status }) => status === 429);
    expect(refused.map(errorCode)).toEqual(Array.from({ length: 4 }, () => 'RATE_LIMITED'));
    expect(refused.every(({ headers }) => Number(headers.get('retry-after')) === 12)).toBe(true);
    expect((await cancelOrder(url, busy, 3)).status).toBe(429);
    expect((await call(url, 'GET', '/v1/account', busy)).status).toBe(429);

    expect((await placeOrder(url, calm, order('a'))).status).toBe(201);
    expect((await call(url, 'GET', '/v1/book')).status).toBe(200);
    expect(await readLog(databaseUrl)).toHaveLength(2 + 5 + 1);
  });

  it('count all requests of an address, but not health checks', async () => {
    const { url } = await start({ RATE_LIMIT_REQUESTS_PER_IP: '4' });
    const paths = ['/v1/book', '/v1/trades', '/v1/account', '/nothing', '/v1/book', '/nothing'];
    const statuses: number[] = [];
    for (const path of paths) {
      statuses.push((await call(url, 'GET', path)).status);
    }
    expect(statuses).toEqual([200, 200, 401, 404, 429, 429]);
    expect((await call(url, 'GET', '/health')).status).toBe(200);
  });

  it('let a client continue after the time it was told', async () => {
    const { url } = await start({ RATE_LIMIT_REQUESTS_PER_IP: '60' });
    await Promise.all(Array.from({ length: 60 }, () => call(url, 'GET', '/v1/book')));
    const refused = await call(url, 'GET', '/v1/book');
    expect([refused.status, refused.headers.get('retry-after')]).toEqual([429, '1']);
    await new Promise((resolve) => setTimeout(resolve, 1_050));
    expect((await call(url, 'GET', '/v1/book')).status).toBe(200);
  });
});

describe('the address of a client', () => {
  it('cannot be forged, and the operator is told about an unknown proxy once', async () => {
    const { url, log } = await start({ RATE_LIMIT_NEW_ACCOUNTS_PER_IP: '2' });
    const statuses = [];
    for (const forged of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) {
      statuses.push((await openFrom(url, forged)).status);
    }
    expect(statuses).toEqual([201, 201, 429]);
    expect(log().match(/TRUSTED_PROXIES/g)).toHaveLength(1);
    expect(log()).not.toContain('198.51.100');
  });

  it('comes from a trusted proxy, which a client cannot deceive', async () => {
    const { url, log } = await start({
      RATE_LIMIT_NEW_ACCOUNTS_PER_IP: '1',
      RATE_LIMIT_NEW_CONNECTIONS_PER_IP: '1',
      TRUSTED_PROXIES: '127.0.0.1',
    });
    const statusOf = async (forwarded: string) => (await openFrom(url, forwarded)).status;
    expect(await statusOf('198.51.100.1')).toBe(201);
    expect(await statusOf('198.51.100.2')).toBe(201);
    expect(await statusOf('198.51.100.1')).toBe(429);
    expect(await statusOf('203.0.113.9, 198.51.100.1')).toBe(429);
    expect(log()).not.toContain('TRUSTED_PROXIES');

    const connect = async (address: string) =>
      (await tryToConnect(url, { 'x-forwarded-for': address })).status;
    expect(await connect('198.51.100.1')).toBe(101);
    expect(await connect('203.0.113.9, 198.51.100.1')).toBe(429);
    expect(await connect('198.51.100.2')).toBe(101);
  });
});

describe('connection limits', () => {
  it('cover new connections per minute', async () => {
    const { url } = await start({ RATE_LIMIT_NEW_CONNECTIONS_PER_IP: '3' });
    for (let index = 0; index < 3; index += 1) {
      const { status, socket } = await tryToConnect(url);
      expect(status).toBe(101);
      socket.terminate();
    }
    const refused = await tryToConnect(url);
    expect(refused.status).toBe(429);
    expect(Number(refused.retryAfter)).toBeGreaterThan(15);
    // A page can ask for the reason, which does not count as an attempt.
    const reason = await call(url, 'GET', '/v1/stream');
    expect([reason.status, errorCode(reason)]).toEqual([429, 'TOO_MANY_CONNECTIONS']);
  });

  it('cover connections at the same time, and free the place of a closed one', async () => {
    const { url } = await start({ STREAM_MAX_CONNECTIONS_PER_IP: '2' });
    const [first] = [await StreamProbe.open(url), await StreamProbe.open(url)];
    expect(await tryToConnect(url)).toMatchObject({ status: 429, retryAfter: '10' });
    first.socket.close();
    await waitUntil('the place is free', async () => {
      return (await call(url, 'GET', '/v1/stream')).status === 426;
    });
    expect((await tryToConnect(url)).status).toBe(101);
    expect((await tryToConnect(url)).status).toBe(429);
  });

  it('are respected by the stream client, which connects as soon as it may', async () => {
    const { url } = await start({ RATE_LIMIT_NEW_CONNECTIONS_PER_IP: '30' });
    await Promise.all(Array.from({ length: 30 }, () => tryToConnect(url)));
    const statuses: StreamStatus[] = [];
    const client = new StreamClient({
      baseUrl: url,
      channels: [{ channel: 'book' }],
      handlers: { onStatus: (status) => statuses.push(status) },
      minBackoffMs: 50,
      maxBackoffMs: 100,
    });
    onTestFinished(() => {
      client.close();
    });
    client.start();
    await waitUntil('it is connected', () => client.status === 'connected');
    expect(statuses).toEqual(['connecting', 'disconnected', 'limited', 'connecting', 'connected']);
  });
});
