import { setTimeout as sleep } from 'node:timers/promises';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { botEnvironment, BotProcess } from '../src/bot-process.ts';

const URL = 'http://127.0.0.1:1';

/** A program that writes the time of every start to a file and then does `body`. */
function setup(body: string, options: { stopTimeoutMs?: number; stableAfterMs?: number } = {}) {
  const root = join(import.meta.dirname, '../../../.data');
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, 'test-host-'));
  const program = join(directory, 'program.mjs');
  const file = join(directory, 'starts');
  writeFileSync(file, '');
  writeFileSync(
    program,
    `import { appendFileSync } from 'node:fs';
     appendFileSync(process.env.STARTS, Date.now() + '\\n');
     ${body}`,
  );
  const log: string[] = [];
  const bots = new BotProcess({
    program,
    nodeOptions: [],
    env: { ...process.env, STARTS: file },
    log: (message) => log.push(message),
    minRestartMs: 100,
    maxRestartMs: 400,
    ...options,
  });
  onTestFinished(async () => {
    await bots.stop();
    rmSync(directory, { recursive: true, maxRetries: 10, retryDelay: 100 });
  });
  const starts = () => readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number);
  const waitForStarts = async (count: number) => {
    const deadline = Date.now() + 20_000;
    while (starts().length < count) {
      expect(Date.now()).toBeLessThan(deadline);
      await sleep(10);
    }
  };
  return { bots, log, starts, waitForStarts };
}

it('starts the bots again after a crash, with longer and longer breaks', async () => {
  const { bots, log, starts, waitForStarts } = setup('process.exit(3);');
  bots.start(URL);
  await waitForStarts(5);
  await bots.stop();
  const waits = log.flatMap((line) => /code 3\)\. Next start in (\d+) ms/.exec(line)?.[1] ?? []);
  expect(waits.slice(0, 4)).toEqual(['100', '200', '400', '400']);
  const count = starts().length;
  await sleep(600);
  expect(starts()).toHaveLength(count);
});

it('forgets earlier crashes once the bots have run for a while', async () => {
  const { bots, log, waitForStarts } = setup('setTimeout(() => process.exit(1), 150);', {
    stableAfterMs: 100,
  });
  bots.start(URL);
  await waitForStarts(4);
  expect(log.filter((line) => line.includes('Next start in 100 ms')).length).toBeGreaterThan(2);
  expect(log.join()).not.toContain('200 ms');
});

it('waits until the bots have stopped', async () => {
  const { bots, log, waitForStarts } = setup(`
    process.on('message', (message) => {
      if (message === 'stop') setTimeout(() => process.exit(0), 300);
    });`);
  bots.start(URL);
  await waitForStarts(1);
  const start = performance.now();
  await bots.stop();
  expect(performance.now() - start).toBeGreaterThan(250);
  expect(log).toHaveLength(1);
});

it('ends bots that do not stop', async () => {
  const { bots, log, waitForStarts } = setup(`process.on('message', () => {});`, {
    stopTimeoutMs: 200,
  });
  bots.start(URL);
  await waitForStarts(1);
  await bots.stop();
  expect(log.at(-1)).toBe('The bots did not stop in time');
});

it('keeps the address of the database from the bots', () => {
  const env = { DATABASE_URL: 'postgresql://secret', BOT_SECRET: 'x', TICKFORGE_URL: 'other' };
  expect(botEnvironment(env, URL)).toEqual({ BOT_SECRET: 'x', TICKFORGE_URL: URL });
});
