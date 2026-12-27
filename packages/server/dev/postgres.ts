import { execFile, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import EmbeddedPostgres from 'embedded-postgres';

const HOST = '127.0.0.1';
const USER = 'postgres';

/** Gitignored directory that holds every local cluster. */
const DATA_ROOT = fileURLToPath(new URL('../../../.data/', import.meta.url));

export interface LocalPostgres {
  /** Creates an empty database and returns its connection URL. */
  createDatabase(name: string): Promise<string>;
  /** Creates the database only if it does not exist yet. */
  ensureDatabase(name: string): Promise<string>;
  stop(): Promise<void>;
}

/**
 * Shuts a cluster down in order and waits until all of its processes are gone.
 * The package's own `stop` kills the process tree on Windows, which can miss a
 * worker that is just being started.
 */
async function stopCluster(cluster: EmbeddedPostgres, databaseDir: string): Promise<void> {
  const system = process.platform === 'win32' ? 'windows' : process.platform;
  const binaries = (await import(`@embedded-postgres/${system}-${process.arch}`)) as {
    pg_ctl: string;
  };
  try {
    await promisify(execFile)(binaries.pg_ctl, ['stop', '-D', databaseDir, '-m', 'fast', '-w']);
  } catch (error) {
    // Ctrl+C reaches PostgreSQL as well, so it may have stopped by itself.
    const server = Reflect.get(cluster, 'process') as ChildProcess | undefined;
    if (server?.exitCode === null) {
      await cluster.stop();
      throw error;
    }
  }
  // Otherwise the package waits at exit for a process that no longer exists.
  Reflect.set(cluster, 'process', undefined);
}

/** A port that was free a moment ago, on the loopback interface. */
export async function findFreePort(): Promise<number> {
  const server = createServer().listen(0, HOST);
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  if (address === null || typeof address === 'string') {
    throw new Error('Could not find a free port');
  }
  return address.port;
}

/**
 * Starts a real PostgreSQL server from the embedded-postgres package, listening
 * on the loopback interface only.
 *
 * A named cluster keeps its data between runs. Without a name the cluster is
 * temporary, and `stop` deletes it.
 */
export async function startPostgres(name?: string): Promise<LocalPostgres> {
  const persistent = name !== undefined;
  const directory = join(DATA_ROOT, name ?? `temporary-${randomBytes(6).toString('hex')}`);
  const databaseDir = join(directory, 'cluster');
  const passwordFile = join(directory, 'password');
  await mkdir(directory, { recursive: true });

  const isNew = !existsSync(join(databaseDir, 'PG_VERSION'));
  if (isNew) {
    await writeFile(passwordFile, randomBytes(24).toString('hex'));
  }
  const password = await readFile(passwordFile, 'utf8');
  const port = await findFreePort();

  let log = '';
  const record = (message: unknown) => {
    log = (log + String(message)).slice(-4_000);
  };
  const cluster = new EmbeddedPostgres({
    databaseDir,
    port,
    user: USER,
    password,
    authMethod: 'scram-sha-256',
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--no-locale'],
    postgresFlags: ['-c', `listen_addresses=${HOST}`],
    onLog: record,
    onError: record,
  });

  try {
    if (isNew) {
      await cluster.initialise();
    }
    await cluster.start();
  } catch (error) {
    throw new Error(`PostgreSQL did not start in ${databaseDir}:\n${log}`, { cause: error });
  }

  const createDatabase = async (database: string) => {
    await cluster.createDatabase(database);
    return urlOf(database);
  };
  const urlOf = (database: string) =>
    `postgresql://${USER}:${password}@${HOST}:${port}/${database}`;

  return {
    createDatabase,
    async ensureDatabase(database) {
      const client = cluster.getPgClient('postgres', HOST);
      await client.connect();
      const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
        database,
      ]);
      await client.end();
      return rowCount === 0 ? createDatabase(database) : urlOf(database);
    },
    async stop() {
      await stopCluster(cluster, databaseDir);
      if (!persistent) {
        await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
  };
}
