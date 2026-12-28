import { setTimeout as sleep } from 'node:timers/promises';
import { HttpClient, StreamClient, type Trade } from '@tickforge/client';
import { expect, it, onTestFinished } from 'vitest';
import { findFreePort } from '../../dev/postgres.ts';
import { openAccount, waitUntil } from '../support/client.ts';
import { createDatabase, replayLog } from '../support/database.ts';
import { startTestServer } from '../support/server.ts';
import { rebuildBook, StreamProbe } from '../support/stream.ts';
import { sendTraffic } from '../support/traffic.ts';

const FAST = { STREAM_BOOK_INTERVAL_MS: '10', STREAM_HEARTBEAT_MS: '200' };

/** Loses messages at random before the client sees them. */
class LossySocket extends WebSocket {
  static lossRate = 0;
  static lost = 0;
  static readonly open = new Set<LossySocket>();

  constructor(url: string | URL) {
    super(url);
    LossySocket.open.add(this);
    this.addEventListener('close', () => LossySocket.open.delete(this));
  }

  override dispatchEvent(event: Event): boolean {
    if (event.type === 'message' && Math.random() < LossySocket.lossRate) {
      LossySocket.lost += 1;
      return true;
    }
    return super.dispatchEvent(event);
  }
}

interface Recorder {
  readonly stream: StreamClient;
  readonly trades: Trade[];
  readonly missed: { count: number };
  readonly gaps: string[];
  readonly books: { readonly sequence: number | null; readonly book: string }[];
}

function record(baseUrl: string, token: string): Recorder {
  const trades: Trade[] = [];
  const gaps: string[] = [];
  const missed = { count: 0 };
  const books: Recorder['books'] = [];
  const stream: StreamClient = new StreamClient({
    baseUrl,
    token,
    channels: [
      { channel: 'book' },
      { channel: 'trades' },
      { channel: 'candles', interval: '1m' },
      { channel: 'account' },
    ],
    minBackoffMs: 20,
    maxBackoffMs: 200,
    webSocket: LossySocket,
    handlers: {
      onBook: ({ bids, asks }) =>
        books.push({ sequence: stream.sequenceOf('book'), book: JSON.stringify({ bids, asks }) }),
      onTrades: (event) => {
        trades.push(...event.trades);
        missed.count += event.missed;
      },
      onGap: (channel) => gaps.push(channel),
    },
  });
  onTestFinished(() => {
    stream.close();
  });
  stream.start();
  return { stream, trades, missed, gaps, books };
}

async function expectSynchronized(recorder: Recorder, url: string, token: string, db: string) {
  const { stream, trades, missed } = recorder;
  const http = new HttpClient({ baseUrl: url, token });
  const { exchange } = (await replayLog(db)).state;
  const channels = ['book', 'trades', 'candles:1m', 'account'] as const;
  await waitUntil(
    'the client has caught up',
    () =>
      channels.every((channel) => stream.isSynchronized(channel)) &&
      stream.sequenceOf('trades') === exchange.lastTradeId &&
      stream.sequenceOf('candles:1m') === exchange.lastTradeId,
  );
  // One more heartbeat reveals the loss of a final message.
  await sleep(500);
  await waitUntil('the book is synchronized', () => stream.isSynchronized('book'));

  const { bids, asks } = stream.book;
  expect({ bids, asks }).toEqual(await http.book());
  expect({ bids, asks }).toEqual(exchange.depth(100));
  expect(trades.map((trade) => trade.tradeId)).toEqual(
    [...new Set(trades.map((trade) => trade.tradeId))].sort((a, b) => a - b),
  );
  expect(trades.length + missed.count).toBe(exchange.lastTradeId);
  expect(stream.accountState?.account).toEqual(await http.account());
  expect([...(stream.accountState?.openOrders.values() ?? [])].map((o) => o.orderId).sort()).toEqual(
    (await http.openOrders()).map((order) => order.orderId).sort(),
  );
}

it('keeps a correct book although messages are lost', async () => {
  const databaseUrl = await createDatabase();
  const { url } = await startTestServer(databaseUrl, FAST);
  const accounts = await Promise.all([openAccount(url), openAccount(url)]);
  const token = accounts[0].token;
  const reference = await (await StreamProbe.open(url)).subscribe({ channel: 'book' });
  LossySocket.lost = 0;
  LossySocket.lossRate = 0.1;
  const recorder = record(url, token);

  await sendTraffic(url, accounts, 2_000, 'lossy');
  expect(LossySocket.lost).toBeGreaterThan(5);
  LossySocket.lossRate = 0;
  await expectSynchronized(recorder, url, token, databaseUrl);
  expect(recorder.gaps).toContain('book');

  // Not only the final book was right, but every one that was reported.
  expect(reference.closed, 'The connection to compare with was lost').toBeNull();
  const correct = new Map<number, string>();
  const messages = reference.of('book');
  const seen = new Set(recorder.books.map(({ sequence }) => sequence));
  messages.forEach(({ sequence }, index) => {
    if (seen.has(sequence)) {
      correct.set(sequence, JSON.stringify(rebuildBook(messages.slice(0, index + 1))));
    }
  });
  expect(recorder.books.length).toBeGreaterThan(20);
  for (const { sequence, book } of recorder.books) {
    expect(book).toBe(correct.get(sequence ?? -1));
  }
});

it('recovers from disconnects and a server restart', async () => {
  const databaseUrl = await createDatabase();
  const env = { ...FAST, PORT: String(await findFreePort()) };
  const first = await startTestServer(databaseUrl, env);
  const { url } = first;
  const accounts = await Promise.all([openAccount(url), openAccount(url)]);
  const token = accounts[0].token;
  const recorder = record(url, token);
  await waitUntil('the client is connected', () => recorder.stream.isSynchronized('book'));

  for (let i = 0; i < 4; i += 1) {
    const traffic = sendTraffic(url, accounts, 300, `cut-${i}`);
    await sleep(100);
    for (const socket of LossySocket.open) {
      socket.close();
    }
    await traffic;
  }
  await expectSynchronized(recorder, url, token, databaseUrl);

  await first.close();
  await waitUntil('the client notices', () => !recorder.stream.isSynchronized('book'));
  await startTestServer(databaseUrl, env);
  await sendTraffic(url, accounts, 300, 'restarted');
  await expectSynchronized(recorder, url, token, databaseUrl);
});
