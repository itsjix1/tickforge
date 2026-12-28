import { isIP } from 'node:net';
import { parseAddressHeader, parseProxies } from './client-address.ts';
import type { LimitOptions } from './limits.ts';
import type { SeasonOptions } from './seasons.ts';
import type { StreamOptions } from './stream/stream-server.ts';

export interface Config extends SeasonOptions {
  /** Without parameters for TLS, which `databaseTls` replaces. */
  readonly databaseUrl: string;
  /** Always with verification of the certificate and the host name. */
  readonly databaseTls: boolean;
  readonly host: string;
  /** Zero picks a free port. */
  readonly port: number;
  readonly logLevel: string;
  /** Commands that may wait or be in progress before new ones get a 503. */
  readonly maxQueue: number;
  /** After this long without an answer, a commit counts as unknown. */
  readonly databaseTimeoutMs: number;
  /** Closes the connection after this long without commands. Zero keeps it open. */
  readonly databaseIdleMs: number;
  /** How long to wait at startup for another instance to release its lock. */
  readonly lockTimeoutMs: number;
  readonly demoCash: number;
  readonly demoAsset: number;
  /** Directory of the built web interface, or `null` for the default one. */
  readonly webRoot: string | null;
  /** Origin of the page as visitors see it. Links to the preview image need it. */
  readonly publicUrl: string | null;
  readonly stream: StreamOptions;
  readonly limits: LimitOptions;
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

  const logLevel = env.LOG_LEVEL ?? 'info';
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new Error(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}`);
  }
  const address = {
    trustedProxies: parseProxies(env.TRUSTED_PROXIES ?? ''),
    header: parseAddressHeader(env.CLIENT_IP_HEADER ?? ''),
  };
  if (address.header !== null && address.trustedProxies.rules.length > 0) {
    throw new Error('Set either CLIENT_IP_HEADER or TRUSTED_PROXIES, not both');
  }
  // Render sets the other one by itself. A domain of one's own needs the first.
  const { PUBLIC_URL = '', RENDER_EXTERNAL_URL = '' } = env;
  const publicUrl = parsePublicUrl(PUBLIC_URL === '' ? RENDER_EXTERNAL_URL : PUBLIC_URL);
  const allowedOrigins = parseOrigins(env.STREAM_ALLOWED_ORIGINS ?? '');
  return {
    publicUrl,
    ...parseDatabaseUrl(env.DATABASE_URL ?? ''),
    host: env.HOST ?? '127.0.0.1',
    port: integer('PORT', 3000, 0, 65_535),
    logLevel,
    maxQueue: integer('MAX_QUEUE', 5_000, 1, 1_000_000),
    databaseTimeoutMs: integer('DATABASE_TIMEOUT_MS', 10_000, 100, 600_000),
    databaseIdleMs: integer('DATABASE_IDLE_MS', 0, 0, 86_400_000),
    lockTimeoutMs: integer('LOCK_TIMEOUT_MS', 10_000, 0, 600_000),
    demoCash: integer('DEMO_CASH', 1_000_000, 0, Number.MAX_SAFE_INTEGER),
    demoAsset: integer('DEMO_ASSET', 10_000, 0, Number.MAX_SAFE_INTEGER),
    seasonLengthMs: integer('SEASON_LENGTH_MINUTES', 0, 0, 5_256_000) * 60_000,
    seasonMaxCommands: integer('SEASON_MAX_COMMANDS', 0, 0, 1_000_000_000),
    webRoot: env.WEB_ROOT === undefined || env.WEB_ROOT === '' ? null : env.WEB_ROOT,
    stream: {
      bookIntervalMs: integer('STREAM_BOOK_INTERVAL_MS', 100, 1, 60_000),
      heartbeatMs: integer('STREAM_HEARTBEAT_MS', 15_000, 100, 600_000),
      maxConnections: integer('STREAM_MAX_CONNECTIONS', 1_000, 1, 100_000),
      maxSubscriptions: integer('STREAM_MAX_SUBSCRIPTIONS', 7, 1, 7),
      maxBufferBytes: integer('STREAM_MAX_BUFFER_BYTES', 1_048_576, 1_024, 1_073_741_824),
      allowedOrigins: publicUrl === null ? allowedOrigins : [publicUrl, ...allowedOrigins],
    },
    limits: {
      requestsPerIp: integer('RATE_LIMIT_REQUESTS_PER_IP', 6_000, 0, 1_000_000),
      requestsPerAccount: integer('RATE_LIMIT_REQUESTS_PER_ACCOUNT', 1_800, 0, 1_000_000),
      newAccountsPerIp: integer('RATE_LIMIT_NEW_ACCOUNTS_PER_IP', 20, 0, 1_000_000),
      newConnectionsPerIp: integer('RATE_LIMIT_NEW_CONNECTIONS_PER_IP', 60, 0, 1_000_000),
      openConnectionsPerIp: integer('STREAM_MAX_CONNECTIONS_PER_IP', 50, 0, 100_000),
      address,
    },
  };
}

/** The address of the page for visitors, or `null` if it is not known. */
function parsePublicUrl(text: string): string | null {
  if (text === '') {
    return null;
  }
  if (!/^https?:\/\//.test(text) || !URL.canParse(text) || new URL(text).pathname !== '/') {
    throw new Error('PUBLIC_URL must be a URL without a path, such as https://market.example');
  }
  return new URL(text).origin;
}

const TLS_PARAMETERS = [
  'ssl',
  'sslmode',
  'sslrootcert',
  'sslcert',
  'sslkey',
  'sslnegotiation',
  'uselibpqcompat',
  'channel_binding',
];

/**
 * A connection to another computer is encrypted, and its certificate and host name are
 * verified, whatever the driver makes of `sslmode=require`. Only an explicit
 * `sslmode=disable` switches that off, for a private network.
 */
function parseDatabaseUrl(text: string): Pick<Config, 'databaseUrl' | 'databaseTls'> {
  if (!/^postgres(ql)?:\/\//.test(text) || !URL.canParse(text)) {
    throw new Error('DATABASE_URL must be a postgresql:// connection URL');
  }
  const url = new URL(text);
  const mode = url.searchParams.get('sslmode');
  if (mode !== null && !['disable', 'require', 'verify-ca', 'verify-full'].includes(mode)) {
    throw new Error('DATABASE_URL must have sslmode=verify-full, or disable in a private network');
  }
  if (/^[^.]+-pooler\./.test(url.hostname)) {
    // In transaction mode the writer lock would not belong to this server alone.
    throw new Error('DATABASE_URL must be the direct connection, not the one of the pooler');
  }
  for (const name of TLS_PARAMETERS) {
    url.searchParams.delete(name);
  }
  return {
    databaseUrl: url.href,
    databaseTls: mode === null ? !isLoopback(url.hostname) : mode !== 'disable',
  };
}

function isLoopback(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  return host === '' || host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));
}

function parseOrigins(text: string): string[] {
  const origins = text
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin !== '');
  for (const origin of origins) {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
      throw new Error('STREAM_ALLOWED_ORIGINS must list origins such as https://example.com');
    }
  }
  return origins;
}
