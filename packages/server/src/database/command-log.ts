import { setTimeout as sleep } from 'node:timers/promises';
import type { FinalLeaderboard } from '@tickforge/protocol';
import type { FastifyBaseLogger } from 'fastify';
import { Client } from 'pg';
import {
  CorruptLogError,
  decodeCommand,
  encodeCommand,
  LOG_VERSION,
  type LogEntry,
} from '../log-format.ts';
import type { SeasonRecord } from '../seasons.ts';
import type { ServerState } from '../state.ts';
import { migrate } from './migrations.ts';

/** Identifies the writer lock. PostgreSQL scopes it to the current database. */
const LOCK_KEY = 7_305_118_264;
const MIN_LOCK_RETRY_MS = 100;
const MAX_LOCK_RETRY_MS = 1_000;
/** How much later than this server PostgreSQL itself ends an idle session. */
const SESSION_GRACE_MS = 60_000;
const PAGE_SIZE = 5_000;
/** Small enough that commands hardly wait for a deletion. */
const DELETE_SIZE = 2_000;
const DELETE_PAUSE_MS = 20;
const CLOSE_TIMEOUT_MS = 2_000;

export interface CommandLogOptions {
  readonly databaseUrl: string;
  /** Encrypts the connection and verifies the certificate and the host name. */
  readonly databaseTls: boolean;
  readonly databaseTimeoutMs: number;
  /** Time without commands after which the connection is closed, or zero for never. */
  readonly databaseIdleMs: number;
  readonly lockTimeoutMs: number;
  readonly logger: FastifyBaseLogger;
}

interface LogRow {
  readonly sequence: string;
  readonly version: number;
  readonly recorded_at_ms: string;
  readonly payload: unknown;
}

interface SeasonRow {
  readonly number: number;
  readonly started_at_ms: string;
  readonly ended_at_ms: string;
  readonly last_sequence: string;
  readonly last_trade_id: string;
  readonly leaderboard: FinalLeaderboard;
}

/**
 * The append-only command log of the current season, and the results of the
 * seasons before.
 *
 * A single connection holds the advisory lock and performs every write. If the
 * connection is lost, so is the lock, and no write can happen without it.
 * Conversely, once another connection has acquired the lock, the old session
 * has ended and whatever it was committing is either in the log or never will
 * be. That makes reading the log after `open` a definite answer.
 */
export class CommandLog {
  readonly #client: Client;
  #closed = false;
  #lossHandler: ((error: Error) => void) | null = null;
  #lossError: Error | null = null;

  private constructor(client: Client) {
    this.#client = client;
    client.on('error', (error) => {
      this.#reportLoss(error);
    });
    client.on('end', () => {
      this.#reportLoss(new Error('Database connection ended'));
    });
  }

  /**
   * Connects, becomes the only writer and brings the schema up to date.
   * `onLocked` is called if another instance is the writer and must stop first.
   */
  static async open(options: CommandLogOptions, onLocked?: () => void): Promise<CommandLog> {
    const client = new Client({
      connectionString: options.databaseUrl,
      ssl: options.databaseTls,
      application_name: 'tickforge',
      keepAlive: true,
      connectionTimeoutMillis: options.databaseTimeoutMs,
      query_timeout: options.databaseTimeoutMs,
    });
    const log = new CommandLog(client);
    try {
      await client.connect();
      await log.#limitIdleTime(options.databaseIdleMs);
      await log.#acquireLock(options.lockTimeoutMs, onLocked);
      await log.#requireDurableCommits(options.logger);
      const applied = await migrate(client);
      if (applied.length > 0) {
        options.logger.info({ migrations: applied }, 'Applied database migrations');
      }
      return log;
    } catch (error) {
      log.abandon();
      throw error;
    }
  }

  /** Calls the handler once if the connection is lost, even if it already was. */
  onLoss(handler: (error: Error) => void): void {
    this.#lossHandler = handler;
    if (this.#lossError !== null) {
      handler(this.#lossError);
    }
  }

  /**
   * Commits the entries in one transaction. When this resolves they are
   * durable. When it rejects they may or may not be.
   */
  append(entries: readonly LogEntry[]): Promise<void> {
    // A single statement is its own transaction and needs one round trip.
    return this.#insert(entries);
  }

  /**
   * Ends a season and begins the next one with the given entries, all in one
   * transaction. Whoever reads the log finds either the old season or the new one.
   * The old entries stay in the table, but count no more.
   *
   * When this rejects, the new season may or may not have begun.
   */
  async startSeason(finished: SeasonRecord, entries: readonly LogEntry[]): Promise<void> {
    const { number, startedAt, endedAt, lastSequence, lastTradeId, price, people, bots } = finished;
    const leaderboard: FinalLeaderboard = { price, people, bots };
    await this.#client.query('BEGIN');
    await this.#client.query('INSERT INTO finished_seasons VALUES ($1, $2, $3, $4, $5, $6)', [
      number,
      startedAt,
      endedAt,
      lastSequence,
      lastTradeId,
      JSON.stringify(leaderboard),
    ]);
    for (let start = 0; start < entries.length; start += PAGE_SIZE) {
      await this.#insert(entries.slice(start, start + PAGE_SIZE));
    }
    // PostgreSQL answers with ROLLBACK, not with an error, if a statement had failed.
    const { command } = await this.#client.query('COMMIT');
    if (command !== 'COMMIT') {
      throw new Error('The new season was rolled back');
    }
  }

  /** The latest seasons that have ended, newest first. */
  async finishedSeasons(limit: number): Promise<SeasonRecord[]> {
    const { rows } = await this.#client.query<SeasonRow>(
      'SELECT * FROM finished_seasons ORDER BY number DESC LIMIT $1',
      [limit],
    );
    return rows.map((row) => ({
      number: row.number,
      startedAt: Number(row.started_at_ms),
      endedAt: Number(row.ended_at_ms),
      lastSequence: Number(row.last_sequence),
      lastTradeId: Number(row.last_trade_id),
      ...row.leaderboard,
    }));
  }

  /**
   * Deletes the entries of finished seasons in small steps. It can be interrupted
   * at any time and started again. The database itself refuses to delete entries of
   * the current season.
   */
  async deleteThrough(lastSequence: number): Promise<number> {
    let total = 0;
    while (!this.#closed) {
      const { rowCount } = await this.#client.query({
        name: 'delete',
        text: `
          DELETE FROM command_log WHERE sequence IN (
            SELECT sequence FROM command_log WHERE sequence <= $1 ORDER BY sequence LIMIT $2)`,
        values: [lastSequence, DELETE_SIZE],
      });
      total += rowCount ?? 0;
      if ((rowCount ?? 0) < DELETE_SIZE) {
        break;
      }
      await sleep(DELETE_PAUSE_MS);
    }
    return total;
  }

  async #insert(entries: readonly LogEntry[]): Promise<void> {
    const { rowCount } = await this.#client.query({
      name: 'append',
      text: `
        INSERT INTO command_log (sequence, version, recorded_at_ms, payload)
        SELECT * FROM unnest($1::bigint[], $2::smallint[], $3::bigint[], $4::jsonb[])`,
      values: [
        entries.map((entry) => entry.sequence),
        entries.map(() => LOG_VERSION),
        entries.map((entry) => entry.timestamp),
        entries.map((entry) => encodeCommand(entry.command)),
      ],
    });
    if (rowCount !== entries.length) {
      throw new Error(`Appended ${rowCount ?? 0} of ${entries.length} commands`);
    }
  }

  /**
   * True if everything in the state is also in the log, which can hold more.
   *
   * Entries can neither be changed nor deleted during a season. So it is enough that
   * none is missing up to the last one of the state, and that this one is the same.
   */
  async contains(state: ServerState): Promise<boolean> {
    const { originSequence, lastEntry } = state;
    const [latest] = await this.finishedSeasons(1);
    if ((latest?.lastSequence ?? 0) !== originSequence) {
      return false; // Another season has begun.
    }
    if (lastEntry === null) {
      return true;
    }
    const { rows } = await this.#client.query<LogRow & { readonly count: string }>(
      `SELECT sequence, version, recorded_at_ms, payload,
         (SELECT count(*) FROM command_log WHERE sequence > $1 AND sequence <= $2) AS count
       FROM command_log WHERE sequence = $2`,
      [originSequence, lastEntry.sequence],
    );
    const [row] = rows;
    return (
      row !== undefined &&
      Number(row.count) === lastEntry.sequence - originSequence &&
      isSameEntry(decodeRow(row), lastEntry)
    );
  }

  /** Reads the log after the given sequence in order. */
  async *read(after: number): AsyncGenerator<LogEntry, void> {
    let last = after;
    for (;;) {
      const { rows } = await this.#client.query<LogRow>({
        name: 'read',
        text: `
          SELECT sequence, version, recorded_at_ms, payload
          FROM command_log WHERE sequence > $1 ORDER BY sequence LIMIT $2`,
        values: [last, PAGE_SIZE],
      });
      for (const row of rows) {
        yield decodeRow(row);
        last = Number(row.sequence);
      }
      if (rows.length < PAGE_SIZE) {
        return;
      }
    }
  }

  /** Drops the connection at once, without waiting for a running statement. */
  abandon(): void {
    this.#closed = true;
    this.#client.connection.stream.destroy();
  }

  /** Ends the session cleanly, which releases the lock. */
  async close(): Promise<void> {
    this.#closed = true;
    const timeout = new AbortController();
    await Promise.race([
      this.#client.end(),
      sleep(CLOSE_TIMEOUT_MS, undefined, { signal: timeout.signal }).catch(() => undefined),
    ]);
    timeout.abort();
    this.abandon();
  }

  #reportLoss(error: Error): void {
    if (this.#closed || this.#lossError !== null) {
      return;
    }
    this.#lossError = error;
    this.#lossHandler?.(error);
  }

  /**
   * If this computer disappears without a word, its session and the lock would stay
   * until PostgreSQL notices. This makes PostgreSQL end an idle session by itself.
   */
  async #limitIdleTime(idleMs: number): Promise<void> {
    if (idleMs > 0) {
      await this.#client.query(`SELECT set_config('idle_session_timeout', $1, false)`, [
        String(idleMs + SESSION_GRACE_MS),
      ]);
    }
  }

  async #acquireLock(timeoutMs: number, onLocked?: () => void): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    for (let retryMs = MIN_LOCK_RETRY_MS; ; retryMs = Math.min(2 * retryMs, MAX_LOCK_RETRY_MS)) {
      const { rows } = await this.#client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1) AS locked',
        [LOCK_KEY],
      );
      if (rows[0]?.locked === true) {
        return;
      }
      if (performance.now() >= deadline) {
        throw new Error('Another server instance is using this database');
      }
      onLocked?.();
      await sleep(retryMs);
    }
  }

  /** A role or database may default to acknowledging commits before a flush. */
  async #requireDurableCommits(logger: FastifyBaseLogger): Promise<void> {
    await this.#client.query(`
      SELECT set_config('synchronous_commit', 'on', false)
      WHERE current_setting('synchronous_commit') = 'off'`);
    const { rows } = await this.#client.query<{ fsync: string }>(
      `SELECT current_setting('fsync') AS fsync`,
    );
    if (rows[0]?.fsync !== 'on') {
      logger.warn('PostgreSQL runs with fsync off: a crash can lose acknowledged commands');
    }
  }
}

const isSameEntry = (a: LogEntry, b: LogEntry) =>
  a.sequence === b.sequence &&
  a.timestamp === b.timestamp &&
  encodeCommand(a.command) === encodeCommand(b.command);

function decodeRow(row: LogRow): LogEntry {
  const sequence = Number(row.sequence);
  const timestamp = Number(row.recorded_at_ms);
  try {
    if (!Number.isSafeInteger(sequence) || !Number.isSafeInteger(timestamp)) {
      throw new CorruptLogError('Number out of range');
    }
    return { sequence, timestamp, command: decodeCommand(row.version, row.payload) };
  } catch (error) {
    if (error instanceof CorruptLogError) {
      throw new CorruptLogError(`Log entry ${row.sequence}: ${error.message}`);
    }
    throw error;
  }
}
