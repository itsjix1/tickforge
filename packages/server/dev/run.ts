import { loadConfig } from '../src/config.ts';
import { startServer } from '../src/server.ts';
import { startPostgres } from './postgres.ts';

/** Runs the server with a local PostgreSQL whose data is kept in `.data/<name>`. */
const postgres = await startPostgres(process.argv[2] ?? 'dev');
const databaseUrl = await postgres.ensureDatabase('tickforge');
console.log('PostgreSQL is running');

const fail = async (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  await postgres.stop();
  process.exit(1);
};

try {
  const server = await startServer(loadConfig({ ...process.env, DATABASE_URL: databaseUrl }), {
    onFatal: (error) => void fail(error),
  });
  console.log(`API is running at ${server.url}. Press Ctrl+C to stop.`);
  let isStopping = false;
  const shutDown = async () => {
    if (isStopping) {
      return;
    }
    isStopping = true;
    await server.close();
    await postgres.stop();
    if (process.connected) {
      process.disconnect?.();
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    // The embedded-postgres package would stop the database first.
    process.removeAllListeners(signal);
    process.once(signal, () => void shutDown());
  }
  if (process.send !== undefined) {
    // The demo asks with a message. If it is gone, nobody else will.
    process.on('message', (message) => {
      if (message === 'stop') {
        void shutDown();
      }
    });
    process.on('disconnect', () => void shutDown());
    process.send({ url: server.url });
  }
} catch (error) {
  await fail(error);
}
