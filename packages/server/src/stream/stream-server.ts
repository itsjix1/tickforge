import { STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { CloseCode, MAX_CLIENT_MESSAGE_BYTES, STREAM_PATH } from '@tickforge/protocol';
import { WebSocketServer } from 'ws';
import { ApiError } from '../errors.ts';
import type { ClientLimits } from '../limits.ts';
import { Connection, type ConnectionOptions, type MarketAccess } from './connection.ts';
import { MarketFeed } from './feed.ts';

const SHUTDOWN_TIMEOUT_MS = 1_000;

export interface StreamOptions extends ConnectionOptions {
  readonly bookIntervalMs: number;
  readonly maxConnections: number;
  /** Origins of other sites' pages that may connect. Programs send no origin. */
  readonly allowedOrigins: readonly string[];
}

/** True for WebSocket requests to the stream. All others stay plain HTTP. */
export function isStreamRequest(request: IncomingMessage): boolean {
  return (
    request.headers.upgrade?.toLowerCase() === 'websocket' &&
    request.url?.split('?', 1)[0] === STREAM_PATH
  );
}

/** Accepts WebSocket connections on the HTTP server's port. */
export class StreamServer {
  readonly feed: MarketFeed;
  readonly #options: StreamOptions;
  readonly #limits: ClientLimits;
  readonly #market: MarketAccess;
  readonly #connections = new Set<Connection>();
  readonly #heartbeat: NodeJS.Timeout;
  readonly #sockets = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    maxPayload: MAX_CLIENT_MESSAGE_BYTES,
    perMessageDeflate: false,
  });
  #isClosing = false;
  #isWaking = false;

  constructor(
    httpServer: Server,
    options: StreamOptions,
    limits: ClientLimits,
    market: MarketAccess,
  ) {
    this.#options = options;
    this.#limits = limits;
    this.#market = market;
    this.feed = new MarketFeed({
      bookIntervalMs: options.bookIntervalMs,
      onLost: () => {
        this.#closeAll(CloseCode.RESTARTING, 'Server is rebuilding its state');
      },
    });
    httpServer.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      this.#upgrade(request, socket, head);
    });
    this.#heartbeat = setInterval(() => {
      for (const connection of this.#connections) {
        connection.heartbeat();
      }
    }, options.heartbeatMs);
  }

  /** Tells every client whether commands wait for the database to wake up. */
  setWaking(isWaking: boolean): void {
    if (this.#isWaking === isWaking) {
      return;
    }
    this.#isWaking = isWaking;
    for (const connection of this.#connections) {
      connection.sendWaking(isWaking);
    }
  }

  /** Tells every client that the server is going away. */
  async close(): Promise<void> {
    this.#isClosing = true;
    clearInterval(this.#heartbeat);
    this.feed.close();
    this.#closeAll(CloseCode.GOING_AWAY, 'Server is shutting down');
    const deadline = performance.now() + SHUTDOWN_TIMEOUT_MS;
    while (this.#connections.size > 0 && performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    for (const connection of this.#connections) {
      connection.terminate();
    }
  }

  #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => {
      socket.destroy();
    });
    let release: () => void;
    try {
      this.#checkUpgrade(request);
      release = this.#limits.openConnection(request);
    } catch (error) {
      refuseUpgrade(socket, error);
      return;
    }
    // Also if the handshake fails, when there will be no connection.
    socket.once('close', release);
    this.#sockets.handleUpgrade(request, socket, head, (webSocket) => {
      const connection = new Connection(webSocket, this.feed, this.#options, this.#market);
      this.#connections.add(connection);
      if (this.#isWaking) {
        connection.sendWaking(true);
      }
      webSocket.once('close', () => this.#connections.delete(connection));
    });
  }

  /** Throws the reason why a request cannot become a connection. */
  #checkUpgrade(request: IncomingMessage): void {
    const { origin, host } = request.headers;
    if (!isStreamRequest(request)) {
      throw new ApiError(404, 'NOT_FOUND', 'No such endpoint');
    } else if (request.url !== STREAM_PATH) {
      // A token in a URL would end up in logs and browser histories.
      throw new ApiError(400, 'VALIDATION_ERROR', 'The stream accepts no query parameters');
    } else if (
      origin !== undefined &&
      !isSameHost(origin, host) &&
      !this.#options.allowedOrigins.includes(origin)
    ) {
      throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', 'This origin is not allowed');
    } else if (this.#isClosing || !this.feed.isReady) {
      throw new ApiError(503, 'UNAVAILABLE', 'The stream is not available');
    } else if (this.#connections.size >= this.#options.maxConnections) {
      throw new ApiError(503, 'TOO_MANY_CONNECTIONS', 'The connection limit is reached');
    }
  }

  #closeAll(code: number, reason: string): void {
    for (const connection of this.#connections) {
      connection.close(code, reason);
    }
  }
}

/**
 * True for pages that this server delivered itself. The scheme is not compared,
 * because a proxy in front of the server may add TLS.
 */
function isSameHost(origin: string, host: string | undefined): boolean {
  return host !== undefined && URL.canParse(origin) && new URL(origin).host === host.toLowerCase();
}

/** Uses the error format of the HTTP API. */
function refuseUpgrade(socket: Duplex, error: unknown): void {
  if (!(error instanceof ApiError)) {
    throw error;
  }
  const { statusCode, code, message, retryAfterSeconds } = error;
  const body = JSON.stringify({ error: { code, message } });
  const retryAfter = retryAfterSeconds === null ? '' : `Retry-After: ${retryAfterSeconds}\r\n`;
  socket.end(
    `HTTP/1.1 ${statusCode} ${STATUS_CODES[statusCode] ?? ''}\r\nConnection: close\r\n` +
      retryAfter +
      `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}
