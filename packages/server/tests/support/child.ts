import { onTestFinished } from 'vitest';
import { NO_LIMITS } from '../../dev/no-limits.ts';
import {
  startServerProcess as start,
  type ServerProcess,
} from '../../dev/server-process.ts';

/** Runs the real entry point in a child process that cannot outlive the test. */
export async function startServerProcess(
  databaseUrl: string,
  env: Readonly<Record<string, string>> = {},
  main?: string,
  stopping?: AbortSignal,
): Promise<ServerProcess> {
  const server = await start(databaseUrl, { ...NO_LIMITS, ...env }, main, stopping);
  onTestFinished(() => server.kill());
  return server;
}
