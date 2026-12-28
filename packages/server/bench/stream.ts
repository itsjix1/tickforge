import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { STREAM_PATH, type ServerMessage } from '@tickforge/protocol';
import { Pool } from 'undici';
import { WebSocket } from 'ws';
import { startPostgres } from '../dev/postgres.ts';
import { NO_LIMITS } from '../dev/no-limits.ts';
import { loadConfig } from '../src/config.ts';
import { startServer } from '../src/server.ts';

/**
 * Measures the time from the confirmed commit of a trade until each client has
 * received it. Server, clients and orders run in different processes on this
 * machine, and all of them read the same monotonic system clock.
 */
const CLIENT_COUNTS = [1, 100, 500];
const ORDERS_PER_SECOND = 100;
const WARMUP_MS = 2_000;
const MEASURE_MS = 12_000;
const CLIENT_PROCESSES = 4;

type Command =
  | { readonly type: 'connect'; readonly url: string; readonly clients: number }
  | { readonly type: 'load'; readonly url: string; readonly durationMs: number }
  | { readonly type: 'collect' };

type Reply =
  | { readonly type: 'ready' }
  | { readonly type: 'latencies'; readonly values: Float64Array }
  /** Pairs of trade ID and time of receipt. */
  | { readonly type: 'receipts'; readonly values: Float64Array };

/** Milliseconds of the system's monotonic clock, equal in all processes. */
const clock = () => Number(process.hrtime.bigint()) / 1e6;

const percentile = (sorted: Float64Array, ratio: number) =>
  sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)] ?? Number.NaN;
const describe = (values: Float64Array) => {
  const sorted = values.toSorted();
  const [p50, p99, max] = [0.5, 0.99, 1].map((ratio) => percentile(sorted, ratio).toFixed(2));
  return `p50 ${p50?.padStart(6)} ms   p99 ${p99?.padStart(6)} ms   max ${max?.padStart(6)} ms`;
};

/** Every order buys one unit from a large resting order: one trade each. */
async function sendOrders(url: string, durationMs: number): Promise<Float64Array> {
  const pool = new Pool(url, { connections: 32, pipelining: 1 });
  const post = async (path: string, token = '', body: object | null = null) => {
    const response = await pool.request({
      method: 'POST',
      path,
      headers: {
        ...(token !== '' && { authorization: `Bearer ${token}` }),
        ...(body !== null && { 'content-type': 'application/json' }),
      },
      body: body === null ? null : JSON.stringify(body),
    });
    const result = (await response.body.json()) as { token: string };
    if (response.statusCode !== 201) {
      throw new Error(`Unexpected reply ${response.statusCode}: ${JSON.stringify(result)}`);
    }
    return result;
  };
  const run = process.hrtime.bigint().toString(36);
  const order = { type: 'limit', price: 100 };
  const seller = await post('/v1/accounts');
  const buyer = await post('/v1/accounts');
  await post('/v1/orders', seller.token, {
    ...order,
    clientOrderId: run,
    side: 'sell',
    quantity: 100_000,
  });

  const latencies: number[] = [];
  const pending: Promise<void>[] = [];
  const buy = async (number: number) => {
    const start = clock();
    const clientOrderId = `${run}-${number}`;
    await post('/v1/orders', buyer.token, { ...order, clientOrderId, side: 'buy', quantity: 1 });
    latencies.push(clock() - start);
  };
  const start = clock();
  await new Promise<void>((resolve) => {
    // A fixed schedule: slow replies do not reduce the load.
    const timer = setInterval(() => {
      const elapsed = Math.min(clock() - start, durationMs);
      while (pending.length < (elapsed * ORDERS_PER_SECOND) / 1_000) {
        pending.push(buy(pending.length));
      }
      if (elapsed >= durationMs) {
        clearInterval(timer);
        resolve();
      }
    }, 5);
  });
  await Promise.all(pending);
  await pool.close();
  return Float64Array.from(latencies);
}

function runWorker(): void {
  const receipts: number[] = [];
  const sockets: WebSocket[] = [];
  const reply = (message: Reply) => process.send?.(message);

  const connect = async (url: string) => {
    const socket = new WebSocket(url.replace('http', 'ws') + STREAM_PATH);
    sockets.push(socket);
    let snapshots = 0;
    const isReady = new Promise<void>((resolve, reject) => {
      socket.on('error', reject);
      socket.on('close', (code) => {
        reject(new Error(`Connection closed with ${code}`));
      });
      socket.on('message', (data: Buffer) => {
        const receivedAt = clock();
        const message = JSON.parse(data.toString()) as ServerMessage;
        if (message.type === 'update' && message.channel === 'trades') {
          for (const { tradeId } of message.trades) {
            receipts.push(tradeId, receivedAt);
          }
        } else if (message.type === 'snapshot') {
          snapshots += 1;
          if (snapshots === 3) {
            resolve();
          }
        }
      });
    });
    await once(socket, 'open');
    // What a trading screen shows.
    for (const name of [
      { channel: 'book' },
      { channel: 'trades' },
      { channel: 'candles', interval: '1m' },
    ]) {
      socket.send(JSON.stringify({ type: 'subscribe', ...name }));
    }
    await isReady;
  };

  process.on('message', (command: Command) => {
    const run = async () => {
      if (command.type === 'connect') {
        for (let i = 0; i < command.clients; i += 1) {
          await connect(command.url);
        }
        reply({ type: 'ready' });
      } else if (command.type === 'load') {
        const values = await sendOrders(command.url, command.durationMs);
        reply({ type: 'latencies', values });
      } else {
        reply({ type: 'receipts', values: Float64Array.from(receipts) });
        for (const socket of sockets) {
          socket.removeAllListeners('close');
          socket.terminate();
        }
      }
    };
    run().catch((error: unknown) => {
      console.error(error);
      process.exit(1);
    });
  });
}

const workers = new Set<ChildProcess>();

function startWorker(): ChildProcess {
  const worker = spawn(
    process.execPath,
    ['--conditions=@tickforge/source', fileURLToPath(import.meta.url), 'worker'],
    { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], serialization: 'advanced' },
  );
  workers.add(worker);
  return worker;
}

async function ask(worker: ChildProcess, command: Command): Promise<Float64Array> {
  const failed = new AbortController();
  const onExit = () => {
    failed.abort(new Error('A worker process failed'));
  };
  worker.once('exit', onExit);
  worker.send(command);
  const [reply] = (await once(worker, 'message', { signal: failed.signal })) as [Reply];
  worker.off('exit', onExit);
  return reply.type === 'ready' ? new Float64Array() : reply.values;
}

async function measure(databaseUrl: string, clients: number): Promise<void> {
  /** Commit time by trade ID. */
  const commits = new Map<number, number>();
  const toSystemClock = clock() - performance.now();
  const server = await startServer(
    loadConfig({
      DATABASE_URL: databaseUrl,
      PORT: '0',
      LOG_LEVEL: 'warn',
      ...NO_LIMITS,
      DEMO_ASSET: '1000000',
    }),
    {
      onFatal: (error) => {
        throw error;
      },
      onApplied: (commands, committedAt) => {
        for (const { outcome } of commands) {
          if (outcome.type === 'orderPlaced') {
            for (const { trade } of outcome.executions) {
              commits.set(trade.tradeId, committedAt + toSystemClock);
            }
          }
        }
      },
    },
  );
  try {
    await measureOn(server.url, commits, clients);
  } finally {
    await server.close();
  }
}

async function measureOn(
  url: string,
  commits: ReadonlyMap<number, number>,
  clients: number,
): Promise<void> {
  const load = startWorker();
  const groups = Array.from({ length: Math.min(clients, CLIENT_PROCESSES) }, startWorker);
  await Promise.all(
    groups.map((worker) =>
      ask(worker, { type: 'connect', url, clients: clients / groups.length }),
    ),
  );
  const measureFrom = clock() + WARMUP_MS;
  const durationMs = WARMUP_MS + MEASURE_MS;
  const replies = await ask(load, { type: 'load', url, durationMs });
  // Time for the last messages to arrive.
  await new Promise((resolve) => setTimeout(resolve, 500));

  const received = await Promise.all(groups.map((worker) => ask(worker, { type: 'collect' })));
  const delays: number[] = [];
  let total = 0;
  for (const values of received) {
    for (let i = 0; i < values.length; i += 2) {
      const commit = commits.get(values[i] ?? 0) ?? Number.NaN;
      total += 1;
      if (commit >= measureFrom) {
        delays.push((values[i + 1] ?? 0) - commit);
      }
    }
  }
  if (total !== commits.size * clients) {
    throw new Error(`Clients received ${total} of ${commits.size * clients} trades`);
  }
  const receipts = delays.length.toLocaleString('en-US');
  const label = `${clients} clients`.padStart(18);
  console.log(`${label}   ${describe(Float64Array.from(delays))}   (${receipts} receipts)`);
  console.log(`  order round trip   ${describe(replies)}`);
  for (const worker of [load, ...groups]) {
    worker.kill();
    workers.delete(worker);
  }
}

if (process.argv[2] === 'worker') {
  runWorker();
} else {
  const postgres = await startPostgres();
  try {
    console.log(`Node ${process.version}, ${process.platform} ${process.arch}`);
    console.log(`${cpus()[0]?.model.trim() ?? 'unknown CPU'}, ${cpus().length} threads`);
    console.log(
      `${ORDERS_PER_SECOND} trades/s for ${MEASURE_MS / 1_000} s after a warm-up.` +
        ' Each client receives book, trades and 1m candles.',
    );
    console.log('\nDelay from commit to receipt of a trade');
    for (const clients of CLIENT_COUNTS) {
      await measure(await postgres.createDatabase(`clients_${clients}`), clients);
    }
  } finally {
    for (const worker of workers) {
      worker.kill();
    }
    await postgres.stop();
  }
}
