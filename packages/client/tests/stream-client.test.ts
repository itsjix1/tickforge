import type { ClientMessage, HelloMessage, ServerMessage, Trade } from '@tickforge/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  reconnectDelay,
  StreamClient,
  type StreamClientOptions,
  type StreamHandlers,
  type StreamStatus,
} from '../src/index.ts';

/** A socket under full control of the test. */
class FakeSocket extends EventTarget {
  static all: FakeSocket[] = [];
  static get last(): FakeSocket {
    return FakeSocket.all.at(-1) ?? expect.fail('There is no connection');
  }

  readonly url: string;
  readonly sent: ClientMessage[] = [];
  readyState = 1;

  constructor(url: string | URL) {
    super();
    this.url = String(url);
    FakeSocket.all.push(this);
  }

  send(text: string): void {
    this.sent.push(JSON.parse(text) as ClientMessage);
  }

  close(): void {
    this.readyState = 3;
  }

  receive(...messages: ServerMessage[]): void {
    for (const message of messages) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
    }
  }

  drop(code = 1006): void {
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
  }
}

const hello = (season: number): HelloMessage => ({
  type: 'hello',
  version: 1,
  heartbeatMs: 1_000,
  time: 5_000,
  season: { number: season, startedAt: 0, endsAt: 9_000, commandsLeft: null },
});
const HELLO = hello(1);
const trade = (tradeId: number): Trade => ({
  tradeId,
  price: 10,
  quantity: 1,
  takerSide: 'buy',
  timestamp: 0,
});
const level = (price: number, quantity: number) => ({ price, quantity, orderCount: 1 });

const start = (options: Partial<StreamClientOptions>): StreamClient => {
  const client = new StreamClient({
    baseUrl: 'http://exchange.example',
    fetch: () => Promise.reject(new Error('Not reachable')),
    channels: [{ channel: 'book' }],
    handlers: {},
    random: () => 1,
    webSocket: FakeSocket as unknown as typeof WebSocket,
    ...options,
  });
  client.start();
  return client;
};

beforeEach(() => {
  FakeSocket.all = [];
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('order book', () => {
  it('applies updates to the snapshot and keeps prices sorted', () => {
    const client = start({});
    expect(FakeSocket.last.url).toBe('ws://exchange.example/v1/stream');
    FakeSocket.last.receive(
      HELLO,
      { type: 'snapshot', channel: 'book', sequence: 7, bids: [level(9, 1)], asks: [level(12, 2)] },
      {
        type: 'update',
        channel: 'book',
        previous: 7,
        sequence: 8,
        bids: [level(10, 3), level(9, 0)],
        asks: [level(11, 1), level(12, 5)],
      },
    );
    expect(client.book.bids).toEqual([level(10, 3)]);
    expect(client.book.asks).toEqual([level(11, 1), level(12, 5)]);
    expect(client.isSynchronized('book')).toBe(true);
  });

  it('asks for a snapshot after a gap and ignores updates until it arrives', () => {
    const onGap = vi.fn();
    const client = start({ handlers: { onGap } });
    const socket = FakeSocket.last;
    const update = (previous: number, quantity: number): ServerMessage => ({
      type: 'update',
      channel: 'book',
      previous,
      sequence: previous + 1,
      bids: [level(1, quantity)],
      asks: [],
    });
    socket.receive(HELLO, { type: 'snapshot', channel: 'book', sequence: 0, bids: [], asks: [] });
    socket.receive(update(1, 5), update(2, 6));

    expect(client.isSynchronized('book')).toBe(false);
    expect(client.book.bids).toEqual([]);
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(socket.sent).toHaveLength(2);

    socket.receive(
      { type: 'snapshot', channel: 'book', sequence: 3, bids: [level(1, 6)], asks: [] },
      update(3, 7),
    );
    expect(client.book.bids).toEqual([level(1, 7)]);
  });

  it('notices with a heartbeat that the last message or a snapshot was missed', () => {
    const client = start({});
    const socket = FakeSocket.last;
    const heartbeat: ServerMessage = { type: 'heartbeat', sequences: { book: 4 } };
    socket.receive(HELLO, heartbeat);
    expect(socket.sent).toHaveLength(1);
    socket.receive(heartbeat);
    expect(socket.sent).toHaveLength(2);

    socket.receive({ type: 'snapshot', channel: 'book', sequence: 4, bids: [], asks: [] });
    socket.receive(heartbeat);
    expect(client.isSynchronized('book')).toBe(true);
    socket.receive({ type: 'heartbeat', sequences: { book: 5 } });
    expect(client.isSynchronized('book')).toBe(false);
    expect(socket.sent).toHaveLength(3);
  });
});

it('reports every trade once across connections and counts those out of reach', () => {
  const onTrades = vi.fn<NonNullable<StreamHandlers['onTrades']>>();
  start({ channels: [{ channel: 'trades' }], handlers: { onTrades }, minBackoffMs: 100 });
  const snapshot = (sequence: number, ...ids: number[]): ServerMessage => ({
    type: 'snapshot',
    channel: 'trades',
    sequence,
    referencePrice: 7,
    trades: ids.map(trade),
  });
  FakeSocket.last.receive(HELLO, snapshot(2, 1, 2), {
    type: 'update',
    channel: 'trades',
    previous: 2,
    sequence: 4,
    referencePrice: 8,
    trades: [trade(3), trade(4)],
  });
  FakeSocket.last.drop();
  vi.advanceTimersByTime(200);
  FakeSocket.last.receive(HELLO, snapshot(6, 3, 4, 5, 6));
  FakeSocket.last.receive(snapshot(6, 3, 4, 5, 6));
  FakeSocket.last.receive(snapshot(20, 18, 19, 20));

  expect(
    onTrades.mock.calls.map(([event]) => [
      event.trades.map((item) => item.tradeId),
      event.missed,
      event.isInitial,
    ]),
  ).toEqual([
    [[1, 2], 0, true],
    [[3, 4], 0, false],
    [[5, 6], 0, false],
    [[18, 19, 20], 11, false],
  ]);
});

describe('connection', () => {
  it('sends the token in the first message and never in the URL', () => {
    start({ channels: [{ channel: 'account' }], token: 'secret', viewer: false });
    FakeSocket.last.receive(HELLO);
    expect(FakeSocket.last.url).not.toContain('secret');
    expect(FakeSocket.last.sent).toEqual([
      { type: 'auth', token: 'secret' },
      { type: 'subscribe', channel: 'account', viewer: false },
    ]);
  });

  it('changes between watching and not watching with one request', () => {
    const channels = [{ channel: 'book' }, { channel: 'trades' }, { channel: 'viewers' }] as const;
    const client = start({ channels, viewer: true });
    const viewers = () =>
      FakeSocket.last.sent.map((m) => (m.type === 'subscribe' ? [m.channel, m.viewer] : null));
    FakeSocket.last.receive(HELLO);
    expect(viewers()).toEqual([
      ['book', true],
      ['trades', false],
      ['viewers', false],
    ]);
    client.setViewer(true);
    client.setViewer(false);
    client.setViewer(false);
    expect(viewers().slice(3)).toEqual([['book', false]]);

    // The choice also holds for the next connection.
    FakeSocket.last.drop();
    client.retryNow();
    expect(FakeSocket.all).toHaveLength(2);
    client.setViewer(true);
    FakeSocket.last.receive(HELLO);
    expect(viewers().map((entry) => entry?.[1])).toEqual([true, false, false]);
    client.retryNow();
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('counts by default, and then stops counting on every channel', () => {
    const client = start({ channels: [{ channel: 'book' }, { channel: 'trades' }] });
    FakeSocket.last.receive(HELLO);
    client.setViewer(false);
    expect(FakeSocket.last.sent).toEqual([
      { type: 'subscribe', channel: 'book' },
      { type: 'subscribe', channel: 'trades' },
      { type: 'subscribe', channel: 'book', viewer: false },
      { type: 'subscribe', channel: 'trades', viewer: false },
    ]);
  });

  it('is replaced with growing delays, which a stable connection resets', () => {
    start({ minBackoffMs: 100, maxBackoffMs: 500 });
    const delays: number[] = [];
    const reconnectTime = () => {
      const { length } = FakeSocket.all;
      const before = Date.now();
      while (FakeSocket.all.length === length) {
        vi.advanceTimersByTime(1);
      }
      return Date.now() - before;
    };
    for (let i = 0; i < 4; i += 1) {
      FakeSocket.last.drop();
      delays.push(reconnectTime());
    }
    expect(delays).toEqual([200, 400, 500, 500]);

    FakeSocket.last.receive(HELLO);
    for (let i = 0; i < 6; i += 1) {
      vi.advanceTimersByTime(1_000);
      FakeSocket.last.receive({ type: 'heartbeat', sequences: {} });
    }
    FakeSocket.last.drop();
    expect(reconnectTime()).toBe(100);
  });

  it('is replaced if it does not begin with the first message of the protocol', () => {
    const client = start({ channels: [{ channel: 'account' }], token: 'secret' });
    const [first] = FakeSocket.all;
    const heartbeat: ServerMessage = { type: 'heartbeat', sequences: {} };
    first?.receive(heartbeat, heartbeat, heartbeat);
    // Without the login, a subscription to private data could never succeed.
    expect(first?.sent).toEqual([]);
    expect(client.status).toBe('disconnected');

    vi.advanceTimersByTime(1_000);
    FakeSocket.last.receive(HELLO);
    expect(FakeSocket.last.sent.map((message) => message.type)).toEqual(['auth', 'subscribe']);
  });

  it('is given up when it goes silent', () => {
    const statuses: StreamStatus[] = [];
    start({ handlers: { onStatus: (status) => statuses.push(status) } });
    FakeSocket.last.receive(HELLO);
    vi.advanceTimersByTime(2_400);
    expect(statuses).toEqual(['connecting', 'connected']);
    vi.advanceTimersByTime(200);
    expect(statuses.at(-1)).toBe('disconnected');
    expect(FakeSocket.last.readyState).toBe(3);
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('is replaced at once after the device slept, and kept after a short pause', () => {
    const onStatus = vi.fn<(status: StreamStatus) => void>();
    const client = start({ handlers: { onStatus } });
    const slept = FakeSocket.last;
    slept.receive(HELLO);
    vi.setSystemTime(Date.now() + 1_400);
    client.resume();
    expect(FakeSocket.all).toHaveLength(1);
    expect(client.lastMessageAt).toBe(Date.now() - 1_400);

    // The clock goes on while timers stand still.
    vi.setSystemTime(Date.now() + 60_000);
    client.resume();
    expect(FakeSocket.all).toHaveLength(2);
    expect(slept.readyState).toBe(3);
    expect(onStatus.mock.calls.flat()).toEqual(['connecting', 'connected', 'connecting']);

    // An attempt that was interrupted counts as well, but not one that has just begun.
    client.resume();
    expect(FakeSocket.all).toHaveLength(2);
    vi.setSystemTime(Date.now() + 5_000);
    client.resume();
    expect(FakeSocket.all).toHaveLength(3);
    FakeSocket.last.receive(HELLO);
    expect(client.status).toBe('connected');
  });

  it('is replaced on request, but not opened again after close', () => {
    const client = start({});
    FakeSocket.last.receive(HELLO);
    client.reconnect();
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.last.drop();
    client.reconnect();
    client.resume();
    expect(FakeSocket.all).toHaveLength(3);
    client.close();
    client.reconnect();
    client.resume();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(3);
  });

  it('is not repeated with a bad token, another version or after close', () => {
    const rejected = start({});
    FakeSocket.last.receive(HELLO);
    FakeSocket.last.drop(4001);
    expect(rejected.status).toBe('unauthorized');

    const outdated = start({});
    FakeSocket.last.receive({ ...HELLO, version: 2 });
    expect(outdated.status).toBe('unsupported');

    const closed = start({});
    FakeSocket.last.drop();
    closed.close();
    expect(closed.status).toBe('closed');

    vi.advanceTimersByTime(120_000);
    expect(FakeSocket.all).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a new season', () => {
  const account = {
    accountId: 1,
    cash: { available: 1, reserved: 0 },
    asset: { available: 1, reserved: 0 },
  };
  const connect = (season: number, tradeIds: readonly number[]) => {
    FakeSocket.last.receive(
      hello(season),
      {
        type: 'snapshot',
        channel: 'trades',
        sequence: tradeIds.at(-1) ?? 7,
        referencePrice: null,
        trades: tradeIds.map(trade),
      },
      {
        type: 'snapshot',
        channel: 'account',
        sequence: 0,
        account,
        openOrders: [],
        hasMoreOrders: false,
        recentFills: tradeIds.map((tradeId) => ({
          ...trade(tradeId),
          orderId: 1,
          side: 'buy',
          role: 'maker',
        })),
      },
    );
  };

  it('starts everything again, also if the numbers continue', () => {
    const seen: unknown[] = [];
    const client = start({
      channels: [{ channel: 'trades' }, { channel: 'account' }],
      handlers: {
        onSeason: ({ season, time, isNew }) => seen.push(['season', season.number, time, isNew]),
        onTrades: ({ trades, missed, isInitial }) =>
          seen.push(['trades', trades.map((t) => t.tradeId), missed, isInitial]),
        onAccount: (_state, { fills, isInitial, mayHaveMissedFills }) =>
          seen.push(['fills', fills.map((f) => f.tradeId), mayHaveMissedFills, isInitial]),
      },
    });
    const reconnect = () => {
      seen.length = 0;
      FakeSocket.last.drop(1012);
      vi.advanceTimersToNextTimer();
    };
    expect(client.seasonNumber).toBeNull();
    connect(1, [6, 7]);
    expect(seen).toEqual([
      ['season', 1, 5_000, false],
      ['trades', [6, 7], 0, true],
      ['fills', [6, 7], false, true],
    ]);

    reconnect();
    connect(1, [6, 7]);
    expect(seen).toEqual([
      ['season', 1, 5_000, false],
      ['fills', [], false, false],
    ]);

    reconnect();
    connect(2, []);
    expect(seen).toEqual([
      ['season', 2, 5_000, true],
      ['trades', [], 0, true],
      ['fills', [], false, true],
    ]);
    expect(client.seasonNumber).toBe(2);

    reconnect();
    connect(3, [9, 10]);
    expect(seen).toEqual([
      ['season', 3, 5_000, true],
      ['trades', [9, 10], 0, true],
      ['fills', [9, 10], false, true],
    ]);
  });
});

it('spreads reconnects over half of the delay', () => {
  const options = { minBackoffMs: 100, maxBackoffMs: 1_000 };
  expect(reconnectDelay(1, options, () => 0)).toBe(50);
  expect(reconnectDelay(1, options, () => 1)).toBe(100);
  expect(reconnectDelay(3, options, () => 0.5)).toBe(300);
  expect(reconnectDelay(60, options, () => 1)).toBe(1_000);
});

describe('a refused connection', () => {
  const refuse = async (reply: Response, afterHello = false) => {
    const statuses: StreamStatus[] = [];
    const asked: string[] = [];
    start({
      handlers: { onStatus: (status) => statuses.push(status) },
      fetch: (input) => {
        asked.push(input instanceof URL ? input.href : '');
        return Promise.resolve(reply);
      },
    });
    if (afterHello) {
      FakeSocket.last.receive(HELLO);
    }
    const before = FakeSocket.all.length;
    FakeSocket.last.drop();
    await vi.advanceTimersByTimeAsync(0);
    return { statuses, asked, attempts: () => FakeSocket.all.length - before };
  };
  const limited = () => new Response('{}', { status: 429, headers: { 'retry-after': '7' } });

  it('is tried again when the server allows it, if a limit was the reason', async () => {
    const { statuses, asked, attempts } = await refuse(limited());
    expect(asked).toEqual(['http://exchange.example/v1/stream']);
    expect(statuses).toEqual(['connecting', 'disconnected', 'limited']);
    await vi.advanceTimersByTimeAsync(6_900);
    expect(attempts()).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(attempts()).toBe(1);
  });

  it.each([503, 502, 200])('means that the market wakes up, if the answer is %i', async (status) => {
    const { statuses, attempts } = await refuse(new Response('Loading', { status }));
    expect(statuses).toEqual(['connecting', 'disconnected', 'waking']);
    await vi.advanceTimersByTimeAsync(600);
    expect(attempts()).toBe(1);
  });

  it('uses the normal backoff for any other reason', async () => {
    const { statuses, attempts } = await refuse(new Response('{}', { status: 426 }));
    expect(statuses).toEqual(['connecting', 'disconnected']);
    await vi.advanceTimersByTimeAsync(600);
    expect(attempts()).toBe(1);
  });

  it('is not asked about if there was a connection', async () => {
    expect((await refuse(limited(), true)).asked).toEqual([]);
  });
});
