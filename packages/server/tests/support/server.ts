import { onTestFinished } from 'vitest';
import { NO_LIMITS } from '../../dev/no-limits.ts';
import { loadConfig } from '../../src/config.ts';
import { startServer, type RunningServer, type ServerHooks } from '../../src/server.ts';

export interface TestServer extends RunningServer {
  /** Everything the server has logged so far. */
  readonly log: () => string;
  readonly fatalErrors: readonly unknown[];
}

/** An empty value means the default. */
export const DEFAULT_LIMITS = Object.fromEntries(Object.keys(NO_LIMITS).map((name) => [name, '']));

/** Runs a server inside the test process and stops it when the test ends. */
export async function startTestServer(
  databaseUrl: string,
  env: Readonly<Record<string, string>> = {},
  hooks: Pick<ServerHooks, 'onApplied'> = {},
): Promise<TestServer> {
  const server = await launchTestServer(databaseUrl, env, hooks);
  onTestFinished(() => server.close());
  return server;
}

/** Like `startTestServer`, but the caller must stop the server. */
export async function launchTestServer(
  databaseUrl: string,
  env: Readonly<Record<string, string>> = {},
  hooks: Pick<ServerHooks, 'onApplied'> = {},
): Promise<TestServer> {
  const lines: string[] = [];
  const fatalErrors: unknown[] = [];
  const config = loadConfig({
    DATABASE_URL: databaseUrl,
    PORT: '0',
    LOG_LEVEL: 'trace',
    LOCK_TIMEOUT_MS: '5000',
    ...NO_LIMITS,
    ...env,
  });
  const server = await startServer(config, {
    ...hooks,
    onFatal: (error) => fatalErrors.push(error),
    logStream: { write: (line) => lines.push(line) },
  });
  let closing: Promise<void> | null = null;
  const close = () => (closing ??= server.close());
  return { url: server.url, hasWebApp: server.hasWebApp, close, log: () => lines.join(''), fatalErrors };
}
