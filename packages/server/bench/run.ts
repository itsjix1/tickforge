import { cpus, totalmem } from 'node:os';
import { Client } from 'pg';
import { startPostgres } from '../dev/postgres.ts';
import { NO_LIMITS } from '../dev/no-limits.ts';
import { startServerProcess, type ServerProcess } from '../dev/server-process.ts';
import { LoadGenerator, type LoadResult } from './load.ts';

const WARMUP_COMMANDS = 5_000;
const WARMUP_CONCURRENCY = 64;
const LOG_COMMANDS = 100_000;
const MAIN_CONCURRENCY = 64;
const RECOVERY_RUNS = 5;
const SWEEP = [
  { concurrency: 1, commands: 4_000 },
  { concurrency: 16, commands: 20_000 },
  { concurrency: 256, commands: 40_000 },
];

/** Enough money that orders are practically never refused. */
const SERVER_ENV = {
  ...NO_LIMITS,
  DEMO_CASH: '1000000000000',
  DEMO_ASSET: '1000000000',
  LOG_LEVEL: 'info',
};

const count = (value: number) => Math.round(value).toLocaleString('en-US');
const percentile = (sorted: Float64Array, ratio: number) =>
  sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)] ?? Number.NaN;
const median = (values: number[]) => percentile(Float64Array.from(values).sort(), 0.5);

async function query<Row extends object>(url: string, text: string): Promise<Row[]> {
  const client = new Client(url);
  await client.connect();
  try {
    return (await client.query<Row>(text)).rows;
  } finally {
    await client.end();
  }
}

function report(name: string, { seconds, latencies, statuses }: LoadResult): void {
  const [p50, p99, max] = [0.5, 0.99, 1].map((ratio) => percentile(latencies, ratio).toFixed(2));
  const replies = [...statuses].map(([status, total]) => `${status}: ${count(total)}`).join(', ');
  console.log(
    `  ${name.padEnd(16)} ${count(latencies.length / seconds).padStart(7)} commands/s` +
      `   p50 ${p50} ms   p99 ${p99} ms   max ${max} ms   (${replies})`,
  );
}

const postgres = await startPostgres();
const servers = new Set<ServerProcess>();
let databases = 0;

/** Warms up a fresh server and database, then measures one load level. */
async function measure(concurrency: number, commands: number): Promise<string> {
  databases += 1;
  const databaseUrl = await postgres.createDatabase(`bench_${databases}`);
  const server = await startServerProcess(databaseUrl, SERVER_ENV);
  servers.add(server);
  const load = new LoadGenerator(server.url, Math.max(concurrency, WARMUP_CONCURRENCY));
  const opened = await load.openAccounts();
  await load.send(WARMUP_COMMANDS - opened, WARMUP_CONCURRENCY);
  report(`${concurrency} connections`, await load.send(commands, concurrency));
  await load.close();
  await server.stop();
  return databaseUrl;
}

async function measureRecovery(databaseUrl: string): Promise<void> {
  const rebuild: number[] = [];
  const ready: number[] = [];
  let commands = 0;
  for (let run = 0; run < RECOVERY_RUNS; run += 1) {
    const start = performance.now();
    const server = await startServerProcess(databaseUrl, SERVER_ENV);
    servers.add(server);
    ready.push(performance.now() - start);
    rebuild.push(server.recovery.durationMs);
    commands = server.recovery.commands;
    await server.stop();
  }
  console.log(
    `  recovery of ${count(commands)} commands, median of ${RECOVERY_RUNS}:` +
      ` ${count(median(rebuild))} ms to rebuild the state,` +
      ` ${count(median(ready))} ms from process start to accepting requests`,
  );
}

try {
  const adminUrl = await postgres.ensureDatabase('postgres');
  const [info] = await query<{ version: string; fsync: string; commit: string }>(
    adminUrl,
    `SELECT current_setting('server_version') AS version, current_setting('fsync') AS fsync,
            current_setting('synchronous_commit') AS commit`,
  );
  console.log(`Node ${process.version}, ${process.platform} ${process.arch}`);
  console.log(
    `${cpus()[0]?.model.trim() ?? 'unknown CPU'}, ${cpus().length} threads,` +
      ` ${count(totalmem() / 2 ** 30)} GiB memory`,
  );
  console.log(
    `PostgreSQL ${info?.version ?? '?'}, fsync ${info?.fsync ?? '?'},` +
      ` synchronous_commit ${info?.commit ?? '?'}`,
  );
  console.log('Load generator, server and database share this machine.');

  // On Windows the default method may stop at the drive's write cache, while
  // fsync also flushes that cache.
  const [initial] = await query<{ method: string }>(
    adminUrl,
    `SELECT current_setting('wal_sync_method') AS method`,
  );
  for (const method of new Set([initial?.method ?? 'fsync', 'fsync'])) {
    await query(adminUrl, `ALTER SYSTEM SET wal_sync_method = '${method}'`);
    await query(adminUrl, 'SELECT pg_reload_conf()');
    console.log(`\nwal_sync_method = ${method}`);

    const databaseUrl = await measure(MAIN_CONCURRENCY, LOG_COMMANDS - WARMUP_COMMANDS);
    const [batches] = await query<{ size: string }>(
      databaseUrl,
      'SELECT count(*)::float8 / count(DISTINCT xmin::text) AS size FROM command_log',
    );
    console.log(`  average batch    ${Number(batches?.size).toFixed(1)} commands per commit`);
    await measureRecovery(databaseUrl);
    for (const { concurrency, commands } of SWEEP) {
      await measure(concurrency, commands);
    }
  }
} finally {
  await Promise.all(Array.from(servers, (server) => server.kill()));
  await postgres.stop();
}
