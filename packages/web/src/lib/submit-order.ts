import {
  ApiError,
  NetworkError,
  reconnectDelay,
  type HttpClient,
  type OrderRequest,
  type OrderResult,
} from '@tickforge/client';

const RETRY = { minBackoffMs: 500, maxBackoffMs: 5_000 };

export type Submission =
  | { readonly type: 'accepted'; readonly result: OrderResult }
  | { readonly type: 'refused'; readonly code: string; readonly status: number };

export interface SubmitOptions {
  readonly signal: AbortSignal;
  /** Called when an answer is missing, before the same order is sent again. */
  readonly onUnknown: () => void;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly random?: () => number;
}

/** 128 random bits. `crypto.randomUUID` is missing on pages without TLS. */
export function newClientOrderId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `web-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** True if this attempt may have been executed although nobody confirmed it. */
function isUnknown(error: unknown): boolean {
  return (
    error instanceof NetworkError ||
    (error instanceof ApiError && error.status >= 500 && !isNotExecuted(error))
  );
}

const isNotExecuted = ({ code, status }: ApiError) =>
  code === 'UNAVAILABLE' || code === 'QUEUE_FULL' || status === 429;

/**
 * Sends an order until its outcome is certain. Every attempt carries the same
 * client order ID, so the exchange executes the order at most once.
 */
export async function submitOrder(
  http: Pick<HttpClient, 'placeOrder'>,
  order: OrderRequest,
  { signal, onUnknown, sleep = wait, random = Math.random }: SubmitOptions,
): Promise<Submission> {
  let hasUnknownAttempt = false;
  for (let attempt = 1; ; attempt += 1) {
    let askedDelayMs = 0;
    signal.throwIfAborted();
    try {
      return { type: 'accepted', result: await http.placeOrder(order) };
    } catch (error) {
      if (error instanceof ApiError) {
        askedDelayMs = error.retryAfterMs;
      }
      if (isUnknown(error)) {
        hasUnknownAttempt = true;
      } else if (!(error instanceof ApiError)) {
        throw error;
      } else if (!hasUnknownAttempt || !isNotExecuted(error)) {
        return { type: 'refused', code: error.code, status: error.status };
      }
      // Otherwise only this attempt was not executed. An earlier one may have been.
    }
    signal.throwIfAborted();
    onUnknown();
    await sleep(Math.max(askedDelayMs, reconnectDelay(attempt, RETRY, random)), signal);
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish);
  });
}
