import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Bots, loadConfig } from '@tickforge/bots';
import { expect, it, onTestFinished } from 'vitest';
import { findFreePort } from '../../dev/postgres.ts';
import { call, waitUntil } from '../support/client.ts';
import { createDatabase, readLog, replayLog } from '../support/database.ts';
import { DEFAULT_LIMITS, startTestServer } from '../support/server.ts';
import { StreamProbe } from '../support/stream.ts';

/** With the default limits, which the bots must be able to live with. */
const SERVER = {
  ...DEFAULT_LIMITS,
  STREAM_BOOK_INTERVAL_MS: '20',
  STREAM_HEARTBEAT_MS: '500',
  DEMO_CASH: '100000000',
};
const BOTS = { BOT_ACTIVITY: '20', BOT_MAX_COMMANDS_PER_SECOND: '100', BOT_IDLE_AFTER_MS: '300' };
const BOT_COUNT = 7;

function tokenFile(): string {
  const directory = mkdtempSync(fileURLToPath(new URL('../../../../.data/test-bots-', import.meta.url)));
  onTestFinished(() => {
    rmSync(directory, { recursive: true });
  });
  return join(directory, 'tokens.json');
}

interface StartedBots {
  readonly bots: Bots;
  readonly log: string[];
  /** Times at which commands were sent. */
  readonly commands: number[];
}

function startBots(url: string, file: string, env: Record<string, string> = {}): StartedBots {
  const log: string[] = [];
  const commands: number[] = [];
  const config = loadConfig({ TICKFORGE_URL: url, BOT_TOKEN_FILE: file, ...BOTS, ...env });
  const bots = new Bots(config, {
    log: (message) => log.push(message),
    fetch: (input, init) => {
      if (init?.method !== 'GET') {
        commands.push(performance.now());
      }
      return fetch(input, init);
    },
  });
  onTestFinished(async () => {
    await bots.stop();
  });
  bots.start();
  return { bots, log, commands };
}

const watch = async (url: string) => (await StreamProbe.open(url)).subscribe({ channel: 'book' });
const bookOf = async (url: string) => (await call(url, 'GET', '/v1/book')).body;
const EMPTY = { bids: [], asks: [] };

/** Highest number of times inside any period of the given length. */
function peak(times: readonly number[], periodMs: number): number {
  let start = 0;
  return times.reduce((highest, time, index) => {
    while (time - (times[start] ?? time) >= periodMs) {
      start += 1;
    }
    return Math.max(highest, index - start + 1);
  }, 0);
}

/** The exchange refuses every order that is not covered by the balance. */
async function expectNoRefusals(databaseUrl: string, log: readonly string[]): Promise<void> {
  const { results } = await replayLog(databaseUrl);
  const refused = results.filter(
    ({ outcome }) => outcome.type === 'orderPlaced' && outcome.placement.status === 'rejected',
  );
  expect(refused).toEqual([]);
  expect(log.filter((line) => /refused|error/i.test(line))).toEqual([]);
}

it('trades only while somebody watches, within all balances', async () => {
  const databaseUrl = await createDatabase();
  const { url } = await startTestServer(databaseUrl, SERVER);
  const counter = await (await StreamProbe.open(url)).subscribe({ channel: 'viewers' });
  const { bots, log } = startBots(url, tokenFile());
  const logLength = async () => (await readLog(databaseUrl)).length;

  // The bots are connected, but neither they nor the counter are viewers.
  await sleep(1_000);
  expect(counter.of('viewers').map((message) => message.viewers)).toEqual([0]);
  expect(await logLength()).toBe(0);

  for (const round of [1, 2]) {
    const before = await logLength();
    const viewer = await watch(url);
    await waitUntil('the bots trade', async () => (await logLength()) > before + 150);
    expect(bots.isActive).toBe(true);
    expect(counter.of('viewers').at(-1)?.viewers).toBe(1);

    viewer.socket.close();
    await waitUntil('the bots pause', () => !bots.isActive);
    await waitUntil('the book is empty', async () => {
      const book = JSON.stringify(await bookOf(url));
      return book === JSON.stringify(EMPTY);
    });
    await sleep(300);
    const paused = await logLength();
    await sleep(1_500);
    expect(await logLength(), `log after pause ${round}`).toBe(paused);
    expect(await bookOf(url)).toEqual(EMPTY);
  }
  expect(await bots.stop()).toBe(true);

  const { results, state } = await replayLog(databaseUrl);
  const created = results.filter(({ outcome }) => outcome.type === 'accountCreated');
  expect(created).toHaveLength(BOT_COUNT);
  expect(state.exchange.lastTradeId).toBeGreaterThan(10);
  await expectNoRefusals(databaseUrl, log);
});

it('asks for no more than the accounts can pay for', async () => {
  const databaseUrl = await createDatabase();
  // Rich in the asset but short of cash, so that most buy orders are too large.
  const { url } = await startTestServer(databaseUrl, { ...SERVER, DEMO_CASH: '500000' });
  const { bots, log } = startBots(url, tokenFile());
  await watch(url);
  await waitUntil('the bots have bought', async () => {
    const { results } = await replayLog(databaseUrl);
    return (
      results.filter(({ entry: { command } }) => {
        return command.type === 'placeOrder' && command.side === 'buy';
      }).length >= 12
    );
  });
  expect(await bots.stop()).toBe(true);
  await expectNoRefusals(databaseUrl, log);
});

it('never exceeds the global rate cap, not even when cancelling', async () => {
  const databaseUrl = await createDatabase();
  const { url } = await startTestServer(databaseUrl, SERVER);
  const { bots, commands } = startBots(url, tokenFile(), {
    BOT_ACTIVITY: '100',
    BOT_MAX_COMMANDS_PER_SECOND: '15',
  });
  await watch(url);
  await sleep(6_000);
  expect(await bots.stop()).toBe(true);

  expect(await bookOf(url)).toEqual(EMPTY);
  const log = await readLog(databaseUrl);
  expect(log).toHaveLength(commands.length);
  expect(commands.length).toBeGreaterThan(70);
  // Measured a moment after the permission, hence the small tolerance.
  expect(peak(commands, 980)).toBeLessThanOrEqual(15);
  // The cap covers the time in the log as well, apart from network delays.
  expect(peak(log.map((entry) => entry.timestamp), 900)).toBeLessThanOrEqual(17);
});

it('keeps its accounts over restarts of the server and of the bots', async () => {
  const databaseUrl = await createDatabase();
  const file = tokenFile();
  const env = { ...SERVER, PORT: String(await findFreePort()) };
  const first = await startTestServer(databaseUrl, env);
  const { url } = first;
  const { bots, log } = startBots(url, file, { BOT_IDLE_AFTER_MS: '5000' });
  await watch(url);
  const lastTrade = async () => (await replayLog(databaseUrl)).state.exchange.lastTradeId;
  await waitUntil('there are trades', async () => (await lastTrade()) > 5);

  await first.close();
  await sleep(500);
  const second = await startTestServer(databaseUrl, env);
  await watch(url);
  const before = await lastTrade();
  await waitUntil('trading continues', async () => (await lastTrade()) > before + 5);
  expect(await bots.stop()).toBe(true);
  expect(await bookOf(url)).toEqual(EMPTY);
  expect(log.filter((line) => /refused|error/i.test(line))).toEqual([]);

  const again = startBots(url, file);
  const continued = await lastTrade();
  await waitUntil('new bots trade', async () => (await lastTrade()) > continued + 5);
  await again.bots.stop();
  const accounts = (await readLog(databaseUrl)).filter((e) => e.command.type === 'createAccount');
  expect(accounts).toHaveLength(BOT_COUNT);
  await second.close();

  // A new, empty server at the same address does not know the tokens.
  const emptyDatabase = await createDatabase();
  await startTestServer(emptyDatabase, env);
  startBots(url, file);
  await watch(url);
  await waitUntil('new accounts are opened', async () => {
    const entries = await readLog(emptyDatabase);
    return entries.filter((e) => e.command.type === 'createAccount').length === BOT_COUNT;
  });
});

it('labels its accounts as bots, also those opened before the label existed', async () => {
  const databaseUrl = await createDatabase();
  const { url } = await startTestServer(databaseUrl, SERVER);
  const file = tokenFile();
  const { token } = (await call(url, 'POST', '/v1/accounts')).body as { token: string };
  writeFileSync(file, JSON.stringify({ [url]: { 'maker-1': token } }));

  const { bots } = startBots(url, file);
  await watch(url);
  const declared = async () =>
    (await readLog(databaseUrl)).flatMap(({ command }) =>
      command.type === 'declareBot' ? [command.accountId] : [],
    );
  await waitUntil('all bots are labelled', async () => (await declared()).length >= BOT_COUNT);
  await bots.stop();
  const accounts = await declared();
  expect(accounts).toHaveLength(BOT_COUNT);
  expect(new Set(accounts).size).toBe(BOT_COUNT);
  expect(accounts).toContain(1);
});

it('cancels orders left by a crash and stops cleanly as a process', async () => {
  const databaseUrl = await createDatabase();
  const { url } = await startTestServer(databaseUrl, SERVER);
  const file = tokenFile();
  const launch = () => {
    const child = spawn(
      process.execPath,
      [
        '--conditions=@tickforge/source',
        fileURLToPath(new URL('../../../bots/src/main.ts', import.meta.url)),
      ],
      {
        env: { ...process.env, ...BOTS, TICKFORGE_URL: url, BOT_TOKEN_FILE: file },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()));
    onTestFinished(() => void child.kill('SIGKILL'));
    return { child, output: () => output, exited: once(child, 'exit') };
  };
  const viewer = await watch(url);
  const hasOrders = async () => JSON.stringify(await bookOf(url)) !== JSON.stringify(EMPTY);

  const crashed = launch();
  await waitUntil('there are orders', hasOrders);
  await sleep(1_000);
  crashed.child.kill('SIGKILL');
  await crashed.exited;
  viewer.socket.close();
  await viewer.waitForClose();
  expect(await hasOrders()).toBe(true);

  const next = launch();
  await waitUntil('the old orders are cancelled', async () => !(await hasOrders()));
  await watch(url);
  await waitUntil('there are orders again', hasOrders);
  next.child.send('stop');
  expect(await next.exited).toEqual([0, null]);
  expect(await bookOf(url)).toEqual(EMPTY);

  const tokens = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, string>>;
  const values = Object.values(tokens[url] ?? {});
  expect(values).toHaveLength(BOT_COUNT);
  for (const token of values) {
    expect(crashed.output() + next.output()).not.toContain(token);
  }
});

it('slows down when the server asks for it, without losing an order', async () => {
  const databaseUrl = await createDatabase();
  const { url } = await startTestServer(databaseUrl, {
    ...SERVER,
    RATE_LIMIT_REQUESTS_PER_IP: '600',
    RATE_LIMIT_REQUESTS_PER_ACCOUNT: '200',
  });
  const { bots, log, commands } = startBots(url, tokenFile());
  await watch(url);
  await sleep(12_000);
  expect(await bots.stop()).toBe(true);

  const entries = await readLog(databaseUrl);
  // Some commands were refused and sent again later.
  expect(commands.length).toBeGreaterThan(entries.length);
  expect(entries.length).toBeGreaterThan(40);
  expect((await replayLog(databaseUrl)).state.exchange.depth(1)).toEqual(EMPTY);
  await expectNoRefusals(databaseUrl, log);
});
