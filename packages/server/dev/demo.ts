import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

/** Builds the web interface, then runs PostgreSQL, the server and the bots until Ctrl+C. */
const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** Cash and asset are worth about the same at the bots' average price. */
const DEFAULTS = {
  DEMO_CASH: '100000000',
  DEMO_ASSET: '10000',
  LOG_LEVEL: 'warn',
};

/** Kept next to the data of the demo, in a gitignored directory. */
function demoSecret(): string {
  const file = path('../../../.data/demo/bot-secret');
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  }
  return readFileSync(file, 'utf8');
}

let isStopping = false;
const children: ChildProcess[] = [];

/**
 * Children do not share this console, or on other systems this process group.
 * Otherwise Ctrl+C would reach all of them at once, and PostgreSQL would stop
 * before the bots have cancelled their orders.
 */
function start(script: string, args: readonly string[], env: Record<string, string>) {
  const child = spawn(
    process.execPath,
    ['--conditions=@tickforge/source', path(script), ...args],
    {
      env: { ...DEFAULTS, ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    },
  );
  child.stdout?.pipe(process.stdout, { end: false });
  child.stderr?.pipe(process.stderr, { end: false });
  child.once('exit', () => {
    if (!isStopping) {
      console.error('A part of the demo stopped unexpectedly');
      process.exitCode = 1;
      void stopAll();
    }
  });
  children.push(child);
  return child;
}

/** Stops the parts in reverse order, each after the last has ended. */
async function stopAll(): Promise<void> {
  if (isStopping) {
    return;
  }
  isStopping = true;
  for (const child of children.toReversed()) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      if (child.connected) {
        child.send('stop');
      }
      const [code] = (await exited) as [number | null];
      if (code !== 0) {
        process.exitCode = 1;
      }
    }
  }
  console.log('Demo stopped');
}

process.on('SIGINT', () => void stopAll());
process.on('SIGTERM', () => void stopAll());
process.on('message', (message) => {
  if (message === 'stop') {
    void stopAll().then(() => {
      process.disconnect?.();
    });
  }
});

async function run(): Promise<void> {
  console.log('Building the web interface');
  await build({ configFile: path('../../web/vite.config.ts'), logLevel: 'warn' });
  if (isStopping) {
    return;
  }
  start('./run.ts', ['demo'], {}).once('message', (message: { readonly url: string }) => {
    if (!isStopping) {
      start('../../bots/src/main.ts', [], {
        TICKFORGE_URL: message.url,
        BOT_SECRET: process.env.BOT_SECRET ?? demoSecret(),
      });
      console.log(`\nOpen the practice market in a browser: ${message.url}\n`);
      console.log('The bots trade only while somebody is watching. Press Ctrl+C to stop.');
    }
  });
}

await run();
