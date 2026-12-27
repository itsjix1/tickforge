import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));

export interface ServerProcess {
  readonly url: string;
  readonly pid: number;
  /** Fields of the log line written after the state was rebuilt. */
  readonly recovery: { readonly commands: number; readonly durationMs: number };
  /** Ends the process at once, without any chance to clean up. */
  kill(): Promise<void>;
  /** Asks for a graceful shutdown and returns the exit code. */
  stop(): Promise<number | null>;
}

/** Runs the real entry point in a separate process on a free port. */
export async function startServerProcess(
  databaseUrl: string,
  env: Readonly<Record<string, string>> = {},
): Promise<ServerProcess> {
  const child = spawn(process.execPath, ['--conditions=@tickforge/source', MAIN], {
    env: { ...process.env, DATABASE_URL: databaseUrl, PORT: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const exited = once(child, 'exit') as Promise<[number | null]>;

  let errors = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    errors += chunk.toString();
  });
  let recovery = { commands: 0, durationMs: 0 };
  const ready = new Promise<string>((resolve, reject) => {
    if (child.stdout === null) {
      reject(new Error('The child process has no standard output'));
      return;
    }
    createInterface({ input: child.stdout }).on('line', (line) => {
      const entry = JSON.parse(line) as { msg: string; url: string } & typeof recovery;
      if (entry.msg === 'Rebuilt state from the command log') {
        recovery = { commands: entry.commands, durationMs: entry.durationMs };
      } else if (entry.msg === 'Ready') {
        resolve(entry.url);
      }
    });
    void exited.then(([code]) => {
      reject(new Error(`Server exited with code ${code ?? 'none'}: ${errors.trim()}`));
    });
  });
  const url = await ready;

  return {
    url,
    pid: child.pid ?? 0,
    recovery,
    async kill() {
      child.kill('SIGKILL');
      await exited;
    },
    async stop() {
      child.send('shutdown');
      const [code] = await exited;
      return code;
    },
  };
}
