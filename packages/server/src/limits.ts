import type { IncomingMessage } from 'node:http';
import {
  clientAddress,
  isLocal,
  limitKey,
  type AddressOptions,
  type ClientAddress,
} from './client-address.ts';
import { ApiError } from './errors.ts';
import { RateLimiter } from './rate-limiter.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** A closed connection frees a place at any time, so this is only a suggestion. */
const OPEN_CONNECTIONS_RETRY_MS = 10_000;

/** Zero switches a limit off. */
export interface LimitOptions {
  readonly requestsPerIp: number;
  readonly requestsPerAccount: number;
  readonly newAccountsPerIp: number;
  readonly newConnectionsPerIp: number;
  readonly openConnectionsPerIp: number;
  readonly address: AddressOptions;
}

/**
 * All limits on what one client may do. Addresses are kept in memory only, and
 * only until the allowance is complete again.
 */
export class ClientLimits {
  readonly #options: LimitOptions;
  readonly #requests: RateLimiter;
  readonly #accountRequests: RateLimiter;
  readonly #newAccounts: RateLimiter;
  readonly #newConnections: RateLimiter;
  readonly #openConnections = new Map<string, number>();

  constructor(options: LimitOptions) {
    this.#options = options;
    this.#requests = new RateLimiter(options.requestsPerIp, MINUTE_MS);
    this.#accountRequests = new RateLimiter(options.requestsPerAccount, MINUTE_MS);
    this.#newAccounts = new RateLimiter(options.newAccountsPerIp, HOUR_MS);
    this.#newConnections = new RateLimiter(options.newConnectionsPerIp, MINUTE_MS);
  }

  /** What a request reveals about a wrong setting for proxies, or `null`. */
  findProxyProblem(request: IncomingMessage): string | null {
    const { header, trustedProxies } = this.#options.address;
    if (header !== null) {
      return isLocal(request) || this.addressOf(request).source === 'proxy'
        ? null
        : 'A request came without the address in CLIENT_IP_HEADER, so it shares its limits';
    }
    return trustedProxies.rules.length === 0 && 'x-forwarded-for' in request.headers
      ? 'Ignored X-Forwarded-For. Behind a proxy, TRUSTED_PROXIES or CLIENT_IP_HEADER must be set'
      : null;
  }

  addressOf(request: IncomingMessage): ClientAddress {
    return clientAddress(request, this.#options.address);
  }

  countRequest(request: IncomingMessage): void {
    refuseIf(this.#requests.take(this.#keyOf(request)), 'RATE_LIMITED', TOO_FAST);
  }

  countAccountRequest(accountId: number): void {
    refuseIf(this.#accountRequests.take(accountId), 'RATE_LIMITED', TOO_FAST);
  }

  countNewAccount(request: IncomingMessage): void {
    refuseIf(
      this.#newAccounts.take(this.#keyOf(request)),
      'TOO_MANY_ACCOUNTS',
      'Too many accounts were opened from this address',
    );
  }

  /** Throws if the client may not open another WebSocket connection now. */
  checkConnection(request: IncomingMessage): void {
    const key = this.#keyOf(request);
    const { openConnectionsPerIp } = this.#options;
    const isFull =
      openConnectionsPerIp > 0 && (this.#openConnections.get(key) ?? 0) >= openConnectionsPerIp;
    refuseIf(
      isFull ? OPEN_CONNECTIONS_RETRY_MS : this.#newConnections.check(key),
      'TOO_MANY_CONNECTIONS',
      'Too many connections from this address',
    );
  }

  /** Counts a new connection. The returned function must be called at its end. */
  openConnection(request: IncomingMessage): () => void {
    this.checkConnection(request);
    const key = this.#keyOf(request);
    this.#newConnections.take(key);
    this.#openConnections.set(key, (this.#openConnections.get(key) ?? 0) + 1);
    return () => {
      const left = (this.#openConnections.get(key) ?? 0) - 1;
      if (left > 0) {
        this.#openConnections.set(key, left);
      } else {
        this.#openConnections.delete(key);
      }
    };
  }

  #keyOf(request: IncomingMessage): string {
    return limitKey(this.addressOf(request).address);
  }
}

const TOO_FAST = 'Too many requests; nothing was executed';

function refuseIf(waitMs: number, code: string, message: string): void {
  if (waitMs > 0) {
    throw new ApiError(429, code, message, Math.ceil(waitMs / 1_000));
  }
}
