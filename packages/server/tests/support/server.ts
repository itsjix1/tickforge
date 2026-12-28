import { onTestFinished } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { startServer, type RunningServer } from '../../src/server.ts';

export interface TestServer extends RunningServer {
  /** Everything the server has logged so far. */
  readonly log: () => string;
  readonly fatalErrors: readonly unknown[];
}

/** Runs a server inside the test process and stops it when the test ends. */
export async function startTestServer(
  databaseUrl: string,
  env: Readonly<Record<string, string>> = {},
): Promise<TestServer> {
  const server = await launchTestServer(databaseUrl, env);
  onTestFinished(() => server.close());
  return server;
}

/** Like `startTestServer`, but the caller must stop the server. */
export async function launchTestServer(
  databaseUrl: string,
  env: Readonly<Record<string, string>> = {},
): Promise<TestServer> {
  const lines: string[] = [];
  const fatalErrors: unknown[] = [];
  const config = loadConfig({
    DATABASE_URL: databaseUrl,
    PORT: '0',
    LOG_LEVEL: 'trace',
    LOCK_TIMEOUT_MS: '5000',
    ...env,
  });
  const server = await startServer(config, {
    onFatal: (error) => fatalErrors.push(error),
    logStream: { write: (line) => lines.push(line) },
  });
  let closing: Promise<void> | null = null;
  const close = () => (closing ??= server.close());
  return { url: server.url, hasWebApp: server.hasWebApp, close, log: () => lines.join(''), fatalErrors };
}
