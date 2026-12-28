import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { HOST_MAIN } from '../../dev/server-process.ts';
import { call, waitUntil } from '../support/client.ts';
import { startServerProcess } from '../support/child.ts';
import { createDatabase, readLog, replayLog } from '../support/database.ts';
import { launchTestServer } from '../support/server.ts';
import { StreamProbe } from '../support/stream.ts';

const BOT_COUNT = 7;
const EMPTY = { bids: [], asks: [] };

const environment = () => ({
  BOT_SECRET: randomBytes(32).toString('base64url'),
  BOT_ACTIVITY: '10',
  BOT_MAX_COMMANDS_PER_SECOND: '100',
  DEMO_CASH: '100000000',
});

const watch = async (url: string) => (await StreamProbe.open(url)).subscribe({ channel: 'book' });

/** Process IDs of all bot processes so far. */
const botPids = (output: string) =>
  [...output.matchAll(/Started the bots as process (\d+)/g)].map(([, pid]) => Number(pid));

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

it('runs the server and the bots, and restarts the bots after a crash', async () => {
  const databaseUrl = await createDatabase();
  const env = environment();
  const host = await startServerProcess(databaseUrl, env, HOST_MAIN);
  await watch(host.url);
  const logLength = async () => (await readLog(databaseUrl)).length;
  await waitUntil('the bots trade', async () => (await logLength()) > 60);

  for (const crash of [1, 2]) {
    const pid = botPids(host.output()).at(-1) ?? expect.fail('No bots');
    process.kill(pid, 'SIGKILL');
    await waitUntil('new bots run', () => botPids(host.output()).length === crash + 1);
    expect((await call(host.url, 'GET', '/health')).status).toBe(200);
    const before = await logLength();
    await waitUntil('they trade', async () => (await logLength()) > before + 60);
  }

  // A clean stop leaves no order, no lock and no process behind.
  expect(await host.stop()).toBe(0);
  expect(botPids(host.output()).some(isRunning)).toBe(false);
  const { state, results } = await replayLog(databaseUrl);
  expect(state.exchange.depth(1)).toEqual(EMPTY);
  expect(results.filter(({ outcome }) => outcome.type === 'accountCreated')).toHaveLength(BOT_COUNT);
  expect(host.output()).toContain('[bots] Stopped\n');
  expect(host.output()).not.toContain(env.BOT_SECRET);
  expect(host.output()).not.toContain('tf_');

  // The next start finds the same accounts.
  const next = await startServerProcess(databaseUrl, { ...env, LOCK_TIMEOUT_MS: '0' }, HOST_MAIN);
  await watch(next.url);
  const before = await logLength();
  await waitUntil('they trade again', async () => (await logLength()) > before + 60);
  expect(await next.stop()).toBe(0);
  const accounts = (await readLog(databaseUrl)).filter((e) => e.command.type === 'createAccount');
  expect(accounts).toHaveLength(BOT_COUNT);
});

it('takes the bots with it if the server is killed', async () => {
  const host = await startServerProcess(await createDatabase(), environment(), HOST_MAIN);
  await waitUntil('the bots run', () => host.output().includes('[bots] Waiting'));
  await host.kill();
  await waitUntil('the bots are gone', () => !botPids(host.output()).some(isRunning), 40_000);
});

it('does not start without a secret for the bots', async () => {
  const databaseUrl = await createDatabase();
  for (const secret of ['', 'hunter2']) {
    const start = startServerProcess(databaseUrl, { BOT_SECRET: secret }, HOST_MAIN);
    await expect(start).rejects.toThrow(/^Server exited with code 1: Fatal: BOT_SECRET must be/);
  }
});

it('stops at once while it waits for another instance', async () => {
  const databaseUrl = await createDatabase();
  const other = await launchTestServer(databaseUrl);
  const controller = new AbortController();
  const start = startServerProcess(
    databaseUrl,
    { ...environment(), LOCK_TIMEOUT_MS: '60000' },
    HOST_MAIN,
    controller.signal,
  );
  const failed = expect(start).rejects.toThrow('Server exited with code 0');
  await sleep(2_500);
  controller.abort();
  const askedAt = performance.now();
  await failed;
  expect(performance.now() - askedAt).toBeLessThan(2_000);
  await other.close();
});
