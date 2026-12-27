import { loadConfig } from '../src/config.ts';
import { startServer } from '../src/server.ts';
import { startPostgres } from './postgres.ts';

/** Runs the server with a local PostgreSQL whose data is kept in `.data/dev`. */
const postgres = await startPostgres('dev');
const databaseUrl = await postgres.ensureDatabase('tickforge');
console.log(`PostgreSQL is running at ${databaseUrl}`);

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
  const shutDown = async () => {
    await server.close();
    await postgres.stop();
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    // The embedded-postgres package would stop the database first.
    process.removeAllListeners(signal);
    process.once(signal, () => void shutDown());
  }
} catch (error) {
  await fail(error);
}
