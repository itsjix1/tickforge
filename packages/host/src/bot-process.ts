import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { Companion } from '@tickforge/server/run';

export interface BotProcessOptions {
  /** The program of the bots, or in tests something in its place. */
  readonly program: string;
  /** Options of Node.js in front of the program. */
  readonly nodeOptions: readonly string[];
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly log: (message: string) => void;
  /** Wait before the first restart. It doubles with every further crash. */
  readonly minRestartMs?: number;
  readonly maxRestartMs?: number;
  /** After running for this long, the next crash counts as the first again. */
  readonly stableAfterMs?: number;
  /** A little more than the bots need at most to cancel all orders. */
  readonly stopTimeoutMs?: number;
}

/**
 * Keeps the bots running in a process of their own. A crash of theirs cannot harm the
 * server, and they reach it only through its public API.
 */
export class BotProcess implements Companion {
  readonly #options: Required<BotProcessOptions>;
  #child: ChildProcess | null = null;
  #restart: NodeJS.Timeout | undefined;
  #crashes = 0;
  #isStopping = false;

  constructor(options: BotProcessOptions) {
    this.#options = {
      minRestartMs: 1_000,
      maxRestartMs: 60_000,
      stableAfterMs: 60_000,
      stopTimeoutMs: 15_000,
      ...options,
    };
  }

  start(url: string): void {
    if (this.#isStopping) {
      return;
    }
    const { program, nodeOptions, env, log } = this.#options;
    const child = spawn(process.execPath, [...nodeOptions, program], {
      env: botEnvironment(env, url),
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      windowsHide: true,
    });
    this.#child = child;
    const startedAt = performance.now();
    let hasEnded = false;
    const ended = (reason: string) => {
      if (hasEnded) {
        return;
      }
      hasEnded = true;
      this.#child = null;
      if (!this.#isStopping) {
        this.#restartLater(url, reason, performance.now() - startedAt);
      }
    };
    child.once('spawn', () => {
      log(`Started the bots as process ${child.pid ?? 0}`);
    });
    child.once('error', (error) => {
      ended(error.message);
    });
    child.once('exit', (code, signal) => {
      ended(signal ?? `code ${code ?? 0}`);
    });
  }

  async stop(): Promise<void> {
    this.#isStopping = true;
    clearTimeout(this.#restart);
    const child = this.#child;
    if (child === null) {
      return;
    }
    const { stopTimeoutMs, log } = this.#options;
    const timeout = setTimeout(() => {
      log('The bots did not stop in time');
      child.kill('SIGKILL');
    }, stopTimeoutMs);
    const exited = once(child, 'exit');
    // Fails only if the process is about to end anyway.
    child.send('stop', () => undefined);
    await exited;
    clearTimeout(timeout);
  }

  #restartLater(url: string, reason: string, ranMs: number): void {
    const { minRestartMs, maxRestartMs, stableAfterMs, log } = this.#options;
    this.#crashes = ranMs >= stableAfterMs ? 1 : this.#crashes + 1;
    const waitMs = Math.min(minRestartMs * 2 ** (this.#crashes - 1), maxRestartMs);
    log(`The bots stopped unexpectedly (${reason}). Next start in ${waitMs} ms`);
    this.#restart = setTimeout(() => {
      this.start(url);
    }, waitMs);
  }
}

/** Bots know the address of the server and their own secret, but not the database. */
export function botEnvironment(env: Readonly<NodeJS.ProcessEnv>, url: string): NodeJS.ProcessEnv {
  const others: NodeJS.ProcessEnv = { ...env, TICKFORGE_URL: url };
  delete others.DATABASE_URL;
  return others;
}
