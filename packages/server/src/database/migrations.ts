import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { Client } from 'pg';

/** Resolves to the package's `migrations` directory from both `src` and `dist`. */
const DIRECTORY = new URL('../../migrations/', import.meta.url);

interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

async function loadMigrations(): Promise<Migration[]> {
  const names = (await readdir(DIRECTORY)).filter((name) => name.endsWith('.sql')).sort();
  return Promise.all(
    names.map(async (name, index) => {
      const version = Number(/^(\d{4})_/.exec(name)?.[1]);
      if (version !== index + 1) {
        throw new Error(`Migration ${name} must be numbered ${index + 1}`);
      }
      // Line endings may differ between checkouts and must not matter.
      const sql = (await readFile(new URL(name, DIRECTORY), 'utf8')).replaceAll('\r\n', '\n');
      return { version, name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    }),
  );
}

/**
 * Applies pending migrations, each in its own transaction. The caller must hold
 * the writer lock, so that two servers never migrate at the same time.
 */
export async function migrate(client: Client): Promise<string[]> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    integer     PRIMARY KEY,
      name       text        NOT NULL,
      checksum   text        NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  const { rows } = await client.query<{ version: number; checksum: string }>(
    'SELECT version, checksum FROM schema_migrations ORDER BY version',
  );
  const migrations = await loadMigrations();
  if (rows.length > migrations.length) {
    throw new Error('The database schema is newer than this server');
  }

  const applied: string[] = [];
  for (const [index, { version, name, sql, checksum }] of migrations.entries()) {
    const existing = rows[index];
    if (existing !== undefined) {
      if (existing.version !== version || existing.checksum !== checksum) {
        throw new Error(`Migration ${name} was changed after it had been applied`);
      }
      continue;
    }
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
        [version, name, checksum],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    applied.push(name);
  }
  return applied;
}
