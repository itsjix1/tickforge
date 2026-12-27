import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import { Client } from 'pg';
import {
  CorruptLogError,
  decodeCommand,
  encodeCommand,
  LOG_VERSION,
  type LogEntry,
} from '../log-format.ts';
import { migrate } from './migrations.ts';

/** Identifies the writer lock. PostgreSQL scopes it to the current database. */
const LOCK_KEY = 7_305_118_264;
const LOCK_RETRY_MS = 100;
const PAGE_SIZE = 5_000;
const CLOSE_TIMEOUT_MS = 2_000;

export interface CommandLogOptions {
  readonly databaseUrl: string;
  readonly databaseTimeoutMs: number;
  readonly lockTimeoutMs: number;
  readonly logger: FastifyBaseLogger;
}

interface LogRow {
  readonly sequence: string;
  readonly version: number;
  readonly recorded_at_ms: string;
  readonly payload: unknown;
}

/**
 * The append-only command log.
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

  /** Connects, becomes the only writer and brings the schema up to date. */
  static async open(options: CommandLogOptions): Promise<CommandLog> {
    const client = new Client({
      connectionString: options.databaseUrl,
      application_name: 'tickforge',
      keepAlive: true,
      connectionTimeoutMillis: options.databaseTimeoutMs,
      query_timeout: options.databaseTimeoutMs,
    });
    const log = new CommandLog(client);
    try {
      await client.connect();
      await log.#acquireLock(options.lockTimeoutMs);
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
  async append(entries: readonly LogEntry[]): Promise<void> {
    // A single statement is its own transaction and needs one round trip.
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

  /** Reads the whole log in order. */
  async *read(): AsyncGenerator<LogEntry, void> {
    let last = 0;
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

  async #acquireLock(timeoutMs: number): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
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
      await sleep(LOCK_RETRY_MS);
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
