export interface BackoffOptions {
  readonly minBackoffMs: number;
  readonly maxBackoffMs: number;
}

/**
 * Time to wait before attempt number `attempt`, counted from 1. The time
 * doubles with each attempt. Half of it is random, so that many clients do not
 * return at the same moment after a server restart.
 */
export function reconnectDelay(
  attempt: number,
  { minBackoffMs, maxBackoffMs }: BackoffOptions,
  random: () => number,
): number {
  const limit = Math.min(maxBackoffMs, minBackoffMs * 2 ** (attempt - 1));
  return limit / 2 + (random() * limit) / 2;
}
