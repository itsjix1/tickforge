import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer, type AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createToken, HttpClient } from '@tickforge/client';
import { Client } from 'pg';
import { WebSocket } from 'ws';
import { NO_LIMITS } from '../../server/dev/no-limits.ts';
import { findFreePort, startPostgres } from '../../server/dev/postgres.ts';

/**
 * Measures what the production build needs on a small cloud instance: memory, start
 * time, database traffic, and the traffic of one viewer. On Windows it runs with hard
 * limits, 512 MB and 0.1 processors by default. PostgreSQL runs without limits.
 *
 *   npm run bench:hosting -- [commands to replay...]
 */
const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const MAIN = path('../dist/main.js');
const MEGABYTES = process.env.LIMIT_MEGABYTES ?? '512';
const PROCESSORS = process.env.LIMIT_PROCESSORS ?? '0.1';
const UNLIMITED = '0';
const WATCH_MS = Number(process.env.WATCH_SECONDS ?? 60) * 1_000;
const VIEWERS = Number(process.env.VIEWERS ?? 1);
const SIZES = process.argv.slice(2).map(Number);

interface Usage {
  /** Working set of each process in megabytes. */
  readonly mb: readonly number[];
  /** Highest committed memory of all processes together. */
  readonly peakMb: number;
  readonly cpuSeconds: number;
}

const log = (label: string, values: Record<string, unknown>) => {
  console.log(label.padEnd(9), JSON.stringify(values));
};

/** Forwards to PostgreSQL and counts what it sends and receives. */
async function countTraffic(databaseUrl: string) {
  const target = new URL(databaseUrl);
  const bytes = { fromDatabase: 0, toDatabase: 0 };
  const proxy = createServer((client) => {
    const upstream = connect(Number(target.port), target.hostname);
    client.on('data', (chunk: Buffer) => (bytes.toDatabase += chunk.length));
    upstream.on('data', (chunk: Buffer) => (bytes.fromDatabase += chunk.length));
    client.pipe(upstream).pipe(client);
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const url = new URL(databaseUrl);
  url.port = String((proxy.address() as AddressInfo).port);
  return { url: url.href, bytes, close: () => proxy.close() };
}

async function startHost(databaseUrl: string, env: Record<string, string> = {}, processors = PROCESSORS) {
  const startedAt = performance.now();
  const isLimited = process.platform === 'win32';
  const program = [process.execPath, MAIN];
  const child = isLimited
    ? spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path('limited.ps1'), MEGABYTES, processors, ...program],
        { env: { ...process.env, ...hostEnvironment(databaseUrl, env) } },
      )
    : spawn(process.execPath, [MAIN], {
        env: { ...process.env, ...hostEnvironment(databaseUrl, env) },
      });
  let usage: Usage = { mb: [], peakMb: 0, cpuSeconds: 0 };
  createInterface({ input: child.stderr }).on('line', (line) => {
    if (line.startsWith('{"mb"')) {
      usage = JSON.parse(line) as Usage;
    } else {
      console.error(line);
    }
  });
  let replayMs = 0;
  let nodeStartedAt = startedAt;
  const url = await new Promise<string>((resolve, reject) => {
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.startsWith('{')) {
        return;
      }
      const entry = JSON.parse(line) as { msg: string; url: string; durationMs: number };
      if (entry.msg === 'Listening') {
        nodeStartedAt = performance.now();
      } else if (entry.msg.startsWith('Rebuilt')) {
        replayMs = entry.durationMs;
      } else if (entry.msg === 'Ready') {
        resolve(entry.url);
      }
    });
    child.once('exit', (code) => {
      reject(new Error(`The host ended with code ${code ?? 'none'}`));
    });
  });
  const readyAt = performance.now();
  return {
    url,
    replayMs,
    listeningMs: Math.round(nodeStartedAt - startedAt),
    readyMs: Math.round(readyAt - startedAt),
    usage: () => usage,
    async kill() {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    },
  };
}

const SECRET = randomBytes(32).toString('base64url');
const hostEnvironment = (databaseUrl: string, env: Record<string, string>) => ({
  DATABASE_URL: databaseUrl,
  BOT_SECRET: SECRET,
  PORT: '0',
  DEMO_CASH: '100000000',
  DEMO_ASSET: '10000',
  ...env,
});

/** Subscribes to everything that the web interface shows, and counts the bytes. */
async function watch(url: string) {
  const token = createToken();
  await new HttpClient({ baseUrl: url, token }).createAccount();
  const socket = new WebSocket(`${url.replace('http', 'ws')}/v1/stream`);
  const traffic = { snapshots: 0, updates: 0, byChannel: {} as Record<string, number> };
  socket.on('message', (data: Buffer) => {
    const { type, channel = type } = JSON.parse(data.toString()) as { type: string; channel?: string };
    const size = data.length + (data.length < 126 ? 2 : 4);
    if (type === 'snapshot') {
      traffic.snapshots += size;
    } else {
      traffic.updates += size;
      traffic.byChannel[channel] = (traffic.byChannel[channel] ?? 0) + size;
    }
  });
  await once(socket, 'open');
  socket.send(JSON.stringify({ type: 'auth', token }));
  for (const name of [
    { channel: 'book' },
    { channel: 'trades' },
    { channel: 'account' },
    { channel: 'candles', interval: '1m' },
    { channel: 'candles', interval: '5m' },
    { channel: 'candles', interval: '15m' },
  ]) {
    socket.send(JSON.stringify({ type: 'subscribe', ...name }));
  }
  return { traffic, close: () => { socket.close(); } };
}

async function query<Row>(databaseUrl: string, text: string, values: unknown[] = []): Promise<Row[]> {
  const client = new Client(databaseUrl);
  await client.connect();
  try {
    return (await client.query(text, values)).rows as Row[];
  } finally {
    await client.end();
  }
}

const countCommands = async (databaseUrl: string) =>
  Number((await query<{ count: string }>(databaseUrl, 'SELECT count(*) FROM command_log'))[0]?.count);

/** Appends copies of the log to itself, with new IDs, until it has `size` commands. */
async function extendLog(databaseUrl: string, size: number): Promise<void> {
  const length = await countCommands(databaseUrl);
  for (let offset = length; offset < size; offset += length) {
    await query(
      databaseUrl,
      `INSERT INTO command_log
       SELECT sequence + $1::bigint, version, recorded_at_ms + $1::bigint,
         CASE payload->>'type'
           WHEN 'placeOrder' THEN jsonb_set(payload, '{clientOrderId}',
             to_jsonb(left(payload->>'clientOrderId', -4) || lpad(($1::bigint / $2)::text, 4, '0')))
           WHEN 'cancelOrder' THEN jsonb_set(payload, '{orderId}',
             to_jsonb((payload->>'orderId')::bigint + $1::bigint))
           WHEN 'createAccount' THEN jsonb_set(payload, '{tokenHash}',
             to_jsonb(encode(sha256(((payload->>'tokenHash') || $1::text)::bytea), 'hex')))
           ELSE payload END
       FROM command_log WHERE sequence <= $2 AND sequence + $1::bigint <= $3 ORDER BY sequence`,
      [offset, length, size],
    );
  }
}

const postgres = await startPostgres();
try {
  const databaseUrl = await postgres.createDatabase('hosting');
  const database = await countTraffic(databaseUrl);
  const { bytes } = database;

  // One viewer, as deployed.
  const host = await startHost(database.url, { PORT: String(await findFreePort()) });
  log('start', { commands: 0, listeningMs: host.listeningMs, readyMs: host.readyMs });
  const viewer = await watch(host.url);
  const others = await Promise.all(Array.from({ length: VIEWERS - 1 }, () => watch(host.url)));
  await sleep(15_000);
  const before = { commands: await countCommands(databaseUrl), ...bytes, ...viewer.traffic, cpu: host.usage().cpuSeconds };
  await sleep(WATCH_MS);
  const minutes = WATCH_MS / 60_000;
  const commands = (await countCommands(databaseUrl)) - before.commands;
  log('watching', {
    viewers: VIEWERS,
    commandsPerMinute: Math.round(commands / minutes),
    viewerKbPerMinute: Math.round((viewer.traffic.updates - before.updates) / minutes / 1_000),
    byChannel: viewer.traffic.byChannel,
    snapshotKb: Math.round(viewer.traffic.snapshots / 1_000),
    toDatabasePerCommand: Math.round((bytes.toDatabase - before.toDatabase) / commands),
    fromDatabasePerCommand: Math.round((bytes.fromDatabase - before.fromDatabase) / commands),
    processors: Number(((host.usage().cpuSeconds - before.cpu) / (WATCH_MS / 1_000)).toFixed(3)),
    ...host.usage(),
  });
  for (const { close } of [viewer, ...others]) {
    close();
  }
  await host.kill();

  if (SIZES.length > 0) {
    // A realistic log, made quickly by the same bots.
    const fast = await postgres.createDatabase('replay');
    const source = await startHost(fast, { BOT_ACTIVITY: '100', BOT_MAX_COMMANDS_PER_SECOND: '200', ...NO_LIMITS }, UNLIMITED);
    const fastViewer = await watch(source.url);
    while ((await countCommands(fast)) < 4_000) {
      await sleep(200);
    }
    fastViewer.close();
    await source.kill();
    const counted = await countTraffic(fast);
    for (const size of SIZES.toSorted((a, b) => a - b)) {
      await extendLog(fast, size);
      await query(fast, 'VACUUM (FULL, ANALYZE) command_log');
      const [sizes] = await query<{ total: string }>(fast, `SELECT pg_total_relation_size('command_log') AS total`);
      const beforeStart = counted.bytes.fromDatabase;
      const { usage, ...run } = await startHost(counted.url, NO_LIMITS);
      await sleep(3_000);
      log('replay', {
        commands: await countCommands(fast),
        storedPerCommand: Math.round(Number(sizes?.total) / size),
        fromDatabaseMb: Number(((counted.bytes.fromDatabase - beforeStart) / 1e6).toFixed(1)),
        listeningMs: run.listeningMs,
        replayMs: run.replayMs,
        readyMs: run.readyMs,
        ...usage(),
      });
      await run.kill();
    }
    counted.close();
  }
  database.close();
} finally {
  await postgres.stop();
}
