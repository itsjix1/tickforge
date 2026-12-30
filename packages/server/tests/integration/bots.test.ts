import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Bots, botToken, loadConfig, type BotsOptions, type Clock } from '@tickforge/bots';
import type { Seasons } from '@tickforge/protocol';
import { expect, it, onTestFinished } from 'vitest';
import { findFreePort } from '../../dev/postgres.ts';
import { call, waitUntil } from '../support/client.ts';
import { createDatabase, readLog, replayLog } from '../support/database.ts';
import { DEFAULT_LIMITS, launchTestServer, startTestServer } from '../support/server.ts';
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

const SECRET = 'not-a-real-secret-only-for-tests-0123456789';

interface StartedBots {
  readonly bots: Bots;
  readonly log: string[];
  /** Times at which commands were sent. */
  readonly commands: number[];
}

function startBots(
  url: string,
  env: Record<string, string> = {},
  options: Partial<BotsOptions> = {},
): StartedBots {
  const log: string[] = [];
  const commands: number[] = [];
  const config = loadConfig({ TICKFORGE_URL: url, BOT_SECRET: SECRET, ...BOTS, ...env });
  const bots = new Bots(config, {
    log: (message) => log.push(message),
    fetch: (input, init) => {
      if (init?.method !== 'GET') {
        commands.push(performance.now());
      }
      return fetch(input, init);
    },
    ...options,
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
  const { bots, log } = startBots(url);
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
  const { bots, log } = startBots(url);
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
  const LIMIT = 15;
  // The time of this clock passes only while the bots wait for the cap, and only after the
  // server has answered every command. So the speed of the machine changes no measured time.
  let now = 0;
  let unanswered = 0;
  const clock: Clock = {
    now: () => now,
    sleep: async (ms) => {
      do {
        await nextTurn();
      } while (unanswered > 0);
      now += ms;
    },
  };
  const sent: { readonly method: string | undefined; readonly time: number }[] = [];
  const applied: number[] = [];

  const databaseUrl = await createDatabase();
  const { url } = await startTestServer(databaseUrl, SERVER, {
    onApplied: (batch) => applied.push(...batch.map(() => now)),
  });
  const env = { BOT_ACTIVITY: '100', BOT_MAX_COMMANDS_PER_SECOND: String(LIMIT) };
  const { bots } = startBots(url, env, {
    clock,
    fetch: async (input, init) => {
      if (init?.method === 'GET') {
        return fetch(input, init);
      }
      sent.push({ method: init?.method, time: now });
      unanswered += 1;
      try {
        return await fetch(input, init);
      } finally {
        unanswered -= 1;
      }
    },
  });
  await watch(url);
  await waitUntil('the bots have sent many commands', () => sent.length > 10 * LIMIT);
  const beforeStop = sent.length;
  expect(await bots.stop()).toBe(true);

  expect(await bookOf(url)).toEqual(EMPTY);
  // At the end there are more orders to cancel than the cap allows at once.
  const last = sent.slice(beforeStop).filter(({ method }) => method === 'DELETE');
  expect(last.length).toBeGreaterThan(LIMIT);
  // The bots use the cap in full, and never more, neither when sending nor in the log.
  expect(peak(sent.map(({ time }) => time), 1_000)).toBe(LIMIT);
  expect(peak(applied, 1_000)).toBe(LIMIT);
  expect(applied).toHaveLength(sent.length);
  expect(await readLog(databaseUrl)).toHaveLength(sent.length);
});

it('keeps its accounts over restarts of the server and of the bots', async () => {
  const databaseUrl = await createDatabase();
  const env = { ...SERVER, PORT: String(await findFreePort()) };
  const first = await startTestServer(databaseUrl, env);
  const { url } = first;
  const { bots, log } = startBots(url, { BOT_IDLE_AFTER_MS: '5000' });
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

  const again = startBots(url);
  const continued = await lastTrade();
  await waitUntil('new bots trade', async () => (await lastTrade()) > continued + 5);
  await again.bots.stop();
  const accounts = (await readLog(databaseUrl)).filter((e) => e.command.type === 'createAccount');
  expect(accounts).toHaveLength(BOT_COUNT);
  await second.close();

  // A new, empty server at the same address does not know the tokens.
  const emptyDatabase = await createDatabase();
  await startTestServer(emptyDatabase, env);
  startBots(url);
  await watch(url);
  await waitUntil('new accounts are opened', async () => {
    const entries = await readLog(emptyDatabase);
    return entries.filter((e) => e.command.type === 'createAccount').length === BOT_COUNT;
  });
});

it('labels its accounts as bots, also those opened before the label existed', async () => {
  const databaseUrl = await createDatabase();
  const { url } = await startTestServer(databaseUrl, SERVER);
  const token = botToken(SECRET, 'maker-1');
  expect((await call(url, 'POST', '/v1/accounts', { token })).status).toBe(201);

  const { bots } = startBots(url);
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
  const launch = () => {
    const child = spawn(
      process.execPath,
      [
        '--conditions=@tickforge/source',
        fileURLToPath(new URL('../../../bots/src/main.ts', import.meta.url)),
      ],
      {
        env: { ...process.env, ...BOTS, TICKFORGE_URL: url, BOT_SECRET: SECRET },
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

  const output = crashed.output() + next.output();
  expect(output).toContain('maker-1 opened account');
  expect(output).not.toContain(SECRET);
  expect(output).not.toContain('tf_');
});

it('opens no second account, however often and wherever the bots start', async () => {
  const databaseUrl = await createDatabase();
  const env = { ...SERVER, SEASON_MAX_COMMANDS: '60' };
  let server = await launchTestServer(databaseUrl, env);
  const accounts = async () => {
    const { results } = await replayLog(databaseUrl);
    return results.filter(({ outcome }) => outcome.type === 'accountCreated').length;
  };
  for (let round = 0; round < 8; round += 1) {
    const viewer = await watch(server.url);
    // Two at the same time, as while a new version replaces the old one.
    const both = [startBots(server.url), startBots(server.url)];
    // The first rounds end while accounts are being opened.
    await sleep(round < 4 ? 20 + 30 * round : 600);
    await Promise.all(both.map(({ bots }) => bots.stop()));
    viewer.socket.close();
    if (round % 3 === 2) {
      await server.close();
      server = await launchTestServer(databaseUrl, env);
    }
  }
  const seasons = (await call(server.url, 'GET', '/v1/seasons')).body as Seasons;
  await server.close();
  expect(await accounts()).toBe(BOT_COUNT);
  expect(seasons.current.number).toBeGreaterThan(1);
});

it('slows down when the server asks for it, without losing an order', async () => {
  const databaseUrl = await createDatabase();
  const { url } = await startTestServer(databaseUrl, {
    ...SERVER,
    RATE_LIMIT_REQUESTS_PER_IP: '600',
    RATE_LIMIT_REQUESTS_PER_ACCOUNT: '200',
  });
  const { bots, log, commands } = startBots(url);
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
