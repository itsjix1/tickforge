export interface BotConfig {
  /** URL of the HTTP API. */
  readonly baseUrl: string;
  /** The tokens of all bots are derived from it. See `botToken`. */
  readonly secret: string;
  readonly marketMakers: number;
  readonly randomTraders: number;
  readonly trendFollowers: number;
  /** Speed of all bots relative to normal. The rate cap still applies. */
  readonly activity: number;
  readonly seed: number;
  /** Long-term average of the simulated fair price. */
  readonly meanPrice: number;
  /** Upper limit for all bots together. */
  readonly maxCommandsPerSecond: number;
  /** The bots pause when nobody has watched the market for this long. */
  readonly idleAfterMs: number;
}

/** The highest accepted cap, far below what the server can handle. */
const HIGHEST_RATE = 200;

/** 32 random bytes are 43 characters as base64, and 64 as hexadecimal digits. */
const MIN_SECRET_LENGTH = 43;

export function loadConfig(env: Readonly<Record<string, string | undefined>>): BotConfig {
  const number = (name: string, fallback: number, min: number, max: number) => {
    const text = env[name] ?? '';
    const value = text === '' ? fallback : Number(text);
    if (!(value >= min && value <= max)) {
      throw new Error(`${name} must be a number from ${min} to ${max}`);
    }
    return value;
  };
  const integer = (name: string, fallback: number, min: number, max: number) => {
    const value = number(name, fallback, min, max);
    if (!Number.isInteger(value)) {
      throw new Error(`${name} must be an integer`);
    }
    return value;
  };

  const url = env.TICKFORGE_URL ?? 'http://127.0.0.1:3000';
  if (!/^https?:\/\//.test(url) || !URL.canParse(url)) {
    throw new Error('TICKFORGE_URL must be an http:// or https:// URL');
  }
  const secret = env.BOT_SECRET ?? '';
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `BOT_SECRET must be a random text of at least ${MIN_SECRET_LENGTH} characters, as from: ` +
        `node -p "crypto.randomBytes(32).toString('base64url')"`,
    );
  }
  return {
    baseUrl: new URL(url).origin,
    secret,
    marketMakers: integer('BOT_MARKET_MAKERS', 2, 0, 20),
    randomTraders: integer('BOT_RANDOM_TRADERS', 4, 0, 50),
    trendFollowers: integer('BOT_TREND_FOLLOWERS', 1, 0, 20),
    activity: number('BOT_ACTIVITY', 1, 0.01, 100),
    seed: integer('BOT_SEED', 1, 0, 2 ** 32 - 1),
    meanPrice: integer('BOT_MEAN_PRICE', 10_000, 100, 1_000_000),
    maxCommandsPerSecond: integer('BOT_MAX_COMMANDS_PER_SECOND', 20, 1, HIGHEST_RATE),
    idleAfterMs: integer('BOT_IDLE_AFTER_MS', 10_000, 0, 3_600_000),
  };
}
