import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

/** Runs PostgreSQL, the server and the bots until Ctrl+C. */
const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** Cash and asset are worth about the same at the bots' average price. */
const DEFAULTS = {
  DEMO_CASH: '100000000',
  DEMO_ASSET: '10000',
  LOG_LEVEL: 'warn',
  BOT_TOKEN_FILE: path('../../../.data/demo/bot-tokens.json'),
};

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

start('./run.ts', ['demo'], {}).once('message', (message: { readonly url: string }) => {
  if (!isStopping) {
    start('../../bots/src/main.ts', [], { TICKFORGE_URL: message.url });
    const suffix = message.url === 'http://127.0.0.1:3000' ? '' : ` ${message.url}`;
    console.log(`To see the market, run in a second terminal: npm run watch:market${suffix}`);
    console.log('The bots trade only while somebody is watching.');
  }
});
