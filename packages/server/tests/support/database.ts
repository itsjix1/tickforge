import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { inject } from 'vitest';
import { decodeCommand, type LogEntry } from '../../src/log-format.ts';
import type { SeasonRecord } from '../../src/seasons.ts';
import { ServerState, type ServerOutcome } from '../../src/state.ts';

/** Runs a query on its own connection, independent of any server under test. */
export async function query<Row extends object>(
  url: string,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  const client = new Client(url);
  await client.connect();
  try {
    return (await client.query<Row>(text, values)).rows;
  } finally {
    await client.end();
  }
}

/** Every test gets its own database, and so its own log and writer lock. */
export async function createDatabase(): Promise<string> {
  const adminUrl = inject('adminUrl');
  const name = `test_${randomBytes(8).toString('hex')}`;
  await query(adminUrl, `CREATE DATABASE ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.href;
}

/** Every season that has ended, oldest first. */
export async function readSeasons(url: string): Promise<SeasonRecord[]> {
  const rows = await query<{
    number: number;
    started_at_ms: string;
    ended_at_ms: string;
    last_sequence: string;
    last_trade_id: string;
    leaderboard: object;
  }>(
    url,
    'SELECT * FROM finished_seasons ORDER BY number',
  );
  return rows.map(
    (row) =>
      ({
        number: row.number,
        startedAt: Number(row.started_at_ms),
        endedAt: Number(row.ended_at_ms),
        lastSequence: Number(row.last_sequence),
        lastTradeId: Number(row.last_trade_id),
        ...row.leaderboard,
      }) as SeasonRecord,
  );
}

/** The whole table, which can still contain entries of finished seasons. */
export async function readLog(url: string): Promise<LogEntry[]> {
  const rows = await query<{
    sequence: string;
    version: number;
    recorded_at_ms: string;
    payload: unknown;
  }>(url, 'SELECT * FROM command_log ORDER BY sequence');
  return rows.map((row) => ({
    sequence: Number(row.sequence),
    timestamp: Number(row.recorded_at_ms),
    command: decodeCommand(row.version, row.payload),
  }));
}

export interface CleanReplay {
  readonly state: ServerState;
  readonly results: readonly { readonly entry: LogEntry; readonly outcome: ServerOutcome }[];
}

/** Rebuilds the state of the current season from the stored log without using the server. */
export async function replayLog(url: string): Promise<CleanReplay> {
  const previous = (await readSeasons(url)).at(-1);
  const state = new ServerState(previous);
  const results = (await readLog(url))
    .filter(({ sequence }) => sequence > (previous?.lastSequence ?? 0))
    .map((entry) => ({ entry, outcome: state.apply(entry) }));
  return { state, results };
}
