import { loadConfig } from './config.ts';
import { startServer, type RunningServer } from './server.ts';

const SHUTDOWN_TIMEOUT_MS = 15_000;

/** Something that runs beside the server and uses it. */
export interface Companion {
  /** Called once, when the server accepts commands. */
  start(url: string): void;
  /** Called before the server stops. Must end within a limited time. */
  stop(): Promise<void>;
}

/** Ends this process with a message, without details that may be secret. */
export function exitWithError(error: unknown): never {
  console.error(`Fatal: ${describe(error)}`);
  process.exit(1);
}

/** Only the message, because error properties may hold connection details. */
function describe(error: unknown): string {
  // Connecting to a name with several addresses fails with one error for each.
  if (error instanceof AggregateError) {
    return error.errors.map(describe).join('; ');
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs the server until this process is asked to stop. `SIGTERM` and `SIGINT` end it
 * cleanly with code 0: the companion first, while the server still answers it.
 */
export async function run(companion?: Companion): Promise<void> {
  let server: RunningServer | null = null;
  let isStopping = false;

  const stop = async (running: RunningServer) => {
    await companion?.stop();
    setTimeout(() => {
      exitWithError(new Error('Shutdown timed out'));
    }, SHUTDOWN_TIMEOUT_MS).unref();
    await running.close();
  };
  const shutDown = () => {
    if (isStopping) {
      return;
    }
    isStopping = true;
    if (server === null) {
      // Nothing was accepted yet. PostgreSQL frees the lock when the connection ends.
      process.exit(0);
    }
    stop(server).then(() => process.exit(0), exitWithError);
  };
  process.on('SIGINT', shutDown);
  process.on('SIGTERM', shutDown);
  // Windows has no SIGTERM, so a parent process can send a message instead.
  process.on('message', (message) => {
    if (message === 'shutdown') {
      shutDown();
    }
  });

  try {
    server = await startServer(loadConfig(process.env), { onFatal: exitWithError });
  } catch (error) {
    exitWithError(error);
  }
  companion?.start(server.url);
}
