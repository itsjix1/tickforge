import { loadConfig } from './config.ts';
import { startServer, type RunningServer } from './server.ts';

const SHUTDOWN_TIMEOUT_MS = 15_000;

function exitWithError(error: unknown): never {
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

let server: RunningServer | null = null;
let isStopping = false;

function shutDown(): void {
  if (isStopping) {
    return;
  }
  isStopping = true;
  if (server === null) {
    // Nothing was accepted yet. PostgreSQL frees the lock when the connection ends.
    process.exit(0);
  }
  setTimeout(() => {
    exitWithError(new Error('Shutdown timed out'));
  }, SHUTDOWN_TIMEOUT_MS).unref();
  server.close().then(() => process.exit(0), exitWithError);
}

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
