export interface Config {
  readonly databaseUrl: string;
  readonly host: string;
  /** Zero picks a free port. */
  readonly port: number;
  readonly logLevel: string;
  /** Commands that may wait or be in progress before new ones get a 503. */
  readonly maxQueue: number;
  /** After this long without an answer, a commit counts as unknown. */
  readonly databaseTimeoutMs: number;
  /** How long to wait at startup for another instance to release its lock. */
  readonly lockTimeoutMs: number;
  readonly demoCash: number;
  readonly demoAsset: number;
}

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

type Environment = Readonly<Record<string, string | undefined>>;

/** Error messages never include values, because a URL may contain a password. */
export function loadConfig(env: Environment): Config {
  const integer = (name: string, fallback: number, min: number, max: number) => {
    const text = env[name] ?? '';
    const value = text === '' ? fallback : Number(text);
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(`${name} must be an integer from ${min} to ${max}`);
    }
    return value;
  };

  const databaseUrl = env.DATABASE_URL ?? '';
  if (!/^postgres(ql)?:\/\//.test(databaseUrl) || !URL.canParse(databaseUrl)) {
    throw new Error('DATABASE_URL must be a postgresql:// connection URL');
  }
  const logLevel = env.LOG_LEVEL ?? 'info';
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new Error(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}`);
  }
  return {
    databaseUrl,
    host: env.HOST ?? '127.0.0.1',
    port: integer('PORT', 3000, 0, 65_535),
    logLevel,
    maxQueue: integer('MAX_QUEUE', 5_000, 1, 1_000_000),
    databaseTimeoutMs: integer('DATABASE_TIMEOUT_MS', 10_000, 100, 600_000),
    lockTimeoutMs: integer('LOCK_TIMEOUT_MS', 10_000, 0, 600_000),
    demoCash: integer('DEMO_CASH', 1_000_000, 0, Number.MAX_SAFE_INTEGER),
    demoAsset: integer('DEMO_ASSET', 10_000, 0, Number.MAX_SAFE_INTEGER),
  };
}
