import { randomBytes } from 'node:crypto';
import type { Outcome } from '@tickforge/exchange';
import { Client } from 'pg';
import { inject } from 'vitest';
import { decodeCommand, type LogEntry } from '../../src/log-format.ts';
import { ServerState } from '../../src/state.ts';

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
  readonly results: readonly { readonly entry: LogEntry; readonly outcome: Outcome }[];
}

/** Rebuilds the state from the stored log without using the server. */
export async function replayLog(url: string): Promise<CleanReplay> {
  const state = new ServerState();
  const results = (await readLog(url)).map((entry) => ({ entry, outcome: state.apply(entry) }));
  return { state, results };
}
