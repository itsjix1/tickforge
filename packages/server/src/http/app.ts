import type { Socket } from 'node:net';
import type { Rejection, RejectionCode } from '@tickforge/exchange';
import {
  MAX_BOOK_LEVELS,
  STREAM_PATH,
  type Account,
  type AccountProfile,
  type Book,
  type CancelResult,
  type Candle,
  type CandleInterval,
  type ClientInfo,
  type FinishedSeason,
  type ErrorBody,
  type Leaderboard,
  type NewAccount,
  type OpenOrder,
  type OrderRequest,
  type OrderResult,
  type Seasons,
  type Trade,
} from '@tickforge/protocol';
import Fastify, {
  LogController,
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import type { Config } from '../config.ts';
import { ApiError, seasonEnded, unavailable } from '../errors.ts';
import { Leaderboards } from '../leaderboard.ts';
import type { ClientLimits } from '../limits.ts';
import type { Sequencer } from '../sequencer.ts';
import type { ServerOutcome } from '../state.ts';
import { isStreamRequest } from '../stream/stream-server.ts';
import { createToken, hashToken, isToken } from '../tokens.ts';
import {
  bookSchema,
  cancelOrderSchema,
  candlesSchema,
  MAX_CANDLES_PER_PAGE,
  MAX_ORDERS_PER_PAGE,
  MAX_TRADES,
  noQuerySchema,
  openOrdersSchema,
  placeOrderSchema,
  seasonSchema,
  tradesSchema,
} from './schemas.ts';

const BODY_LIMIT_BYTES = 4_096;
const REQUEST_TIMEOUT_MS = 30_000;
const LEADERBOARD_MAX_AGE_MS = 1_000;
const HEALTH_PATH = '/health';

export interface LogStream {
  write(line: string): void;
}

/** Creates the HTTP server without routes, so that its logger can be used first. */
export function createApp(logLevel: string, logStream?: LogStream) {
  const app = Fastify({
    bodyLimit: BODY_LIMIT_BYTES,
    requestTimeout: REQUEST_TIMEOUT_MS,
    // Other upgrade requests, such as h2c, are answered as plain HTTP.
    http: { shouldUpgradeCallback: isStreamRequest },
    // While shutting down, requests get this API's own error format instead.
    return503OnClosing: false,
    logController: new LogController({ disableRequestLogging: true }),
    logger: {
      level: logLevel,
      ...(logStream && { stream: logStream }),
      serializers: {
        // Headers and query strings are left out because they may hold tokens.
        req: (request) => ({ method: request.method, path: request.url.split('?', 1)[0] }),
      },
    },
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
    frameworkErrors: (error, _request, reply: FastifyReply) => {
      void sendError(reply, 400, 'BAD_REQUEST', error.message);
    },
    clientErrorHandler: rejectMalformedRequest,
  });

  // Accepted by default, but every body of this API is JSON.
  app.removeContentTypeParser('text/plain');

  app.setErrorHandler<FastifyError | ApiError>((error, request, reply) => {
    if (error instanceof ApiError) {
      if (error.retryAfterSeconds !== null) {
        void reply.header('retry-after', String(error.retryAfterSeconds));
      }
      return sendError(reply, error.statusCode, error.code, error.message);
    }
    if (error.validation !== undefined) {
      return sendError(reply, 400, 'VALIDATION_ERROR', error.message);
    }
    switch (error.statusCode) {
      case 400:
        return sendError(reply, 400, 'BAD_REQUEST', error.message);
      case 413:
        return sendError(reply, 413, 'PAYLOAD_TOO_LARGE', error.message);
      case 415:
        return sendError(reply, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Send application/json');
      default:
        request.log.error({ err: error, req: request }, 'Request failed');
        return sendError(reply, 500, 'INTERNAL_ERROR', 'Something went wrong');
    }
  });
  app.setNotFoundHandler((_request, reply) =>
    sendError(reply, 404, 'NOT_FOUND', 'No such endpoint'),
  );
  return app;
}

export function registerRoutes(
  app: FastifyInstance,
  sequencer: Sequencer,
  limits: ClientLimits,
  isStreamReady: () => boolean,
  { demoCash, demoAsset }: Pick<Config, 'demoCash' | 'demoAsset'>,
): void {
  let hasWarned = false;
  // Health checks must not fail because somebody else uses the same address.
  app.addHook('onRequest', (request, reply, done) => {
    // Prices and balances are out of date at once. Files of the page set their own rule.
    void reply.header('cache-control', 'no-store');
    if (request.routeOptions.url !== HEALTH_PATH) {
      const problem = hasWarned ? null : limits.findProxyProblem(request.raw);
      if (problem !== null) {
        hasWarned = true;
        app.log.warn(problem);
      }
      limits.countRequest(request.raw);
    }
    done();
  });

  // Tells callers only their own address. With it, anyone who runs this server can
  // check that a proxy does not let clients choose one.
  app.get(
    '/v1/client',
    { schema: noQuerySchema },
    (request): ClientInfo => limits.addressOf(request.raw),
  );

  app.get(HEALTH_PATH, (_request, reply) => {
    const { status } = sequencer;
    switch (status) {
      case 'running':
      case 'asleep':
      case 'waking': {
        const database = status === 'running' ? 'connected' : status;
        return { status: 'ok', database, lastSequence: sequencer.state.exchange.lastSequence };
      }
      case 'standby':
        // The other instance is stopped only after this one is reported as healthy.
        return { status };
      default:
        return reply.code(503).send({ status });
    }
  });

  app.get<{ Querystring: { levels?: string } }>(
    '/v1/book',
    { schema: bookSchema },
    ({ query }): Book => {
      const levels = parseLimit('levels', query.levels, 20, MAX_BOOK_LEVELS);
      return sequencer.state.exchange.depth(levels);
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    '/v1/trades',
    { schema: tradesSchema },
    ({ query }): { trades: Trade[] } => {
      const limit = parseLimit('limit', query.limit, 50, MAX_TRADES);
      return { trades: sequencer.state.exchange.recentTrades(limit) };
    },
  );

  app.get<{ Querystring: { interval: CandleInterval; limit?: string; before?: string } }>(
    '/v1/candles',
    { schema: candlesSchema },
    ({ query }): { interval: CandleInterval; candles: Candle[] } => {
      const { interval, limit, before } = query;
      const candles = sequencer.state.candles[interval].latest(
        parseLimit('limit', limit, 100, MAX_CANDLES_PER_PAGE),
        before === undefined ? undefined : Number(before),
      );
      return { interval, candles };
    },
  );

  app.post('/v1/accounts', { schema: noQuerySchema }, async (request, reply) => {
    const token = chosenToken(request) ?? createToken();
    // Asking again for an existing account is free, like any other request.
    if (sequencer.state.findAccountId(hashToken(token)) === null) {
      limits.countNewAccount(request.raw);
    }
    const { outcome, replayed } = await sequencer.submit({
      type: 'createAccount',
      cash: demoCash,
      asset: demoAsset,
      tokenHash: hashToken(token),
    });
    if (outcome.type !== 'accountCreated') {
      throw refusal(outcome);
    }
    const account: NewAccount = { ...outcome.account, token };
    if (replayed) {
      void reply.header('idempotent-replay', 'true');
    }
    return reply
      .code(replayed ? 200 : 201)
      .header('cache-control', 'no-store')
      .send(account);
  });

  /** Runs before the body is parsed, so strangers cannot probe validation. */
  const accountIds = new WeakMap<FastifyRequest, number>();
  const authenticate = (request: FastifyRequest, _reply: FastifyReply, done: () => void) => {
    const token = /^Bearer ([\w-]{1,128})$/i.exec(request.headers.authorization ?? '')?.[1];
    const accountId =
      token === undefined ? null : sequencer.state.findAccountId(hashToken(token));
    if (accountId === null) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Send a valid API token as a bearer token');
    }
    limits.countAccountRequest(accountId);
    accountIds.set(request, accountId);
    done();
  };
  const accountIdOf = (request: FastifyRequest): number => {
    const accountId = accountIds.get(request);
    if (accountId === undefined) {
      throw new Error('Route is missing authentication');
    }
    return accountId;
  };

  app.get(
    '/v1/account',
    { schema: noQuerySchema, onRequest: authenticate },
    (request): Account => {
      const account = sequencer.state.exchange.account(accountIdOf(request));
      if (account === null) {
        throw unavailable();
      }
      return account;
    },
  );

  const profileOf = (accountId: number): AccountProfile => {
    const profile = sequencer.state.profile(accountId);
    if (profile === null) {
      throw unavailable();
    }
    return profile;
  };

  app.get(
    '/v1/account/profile',
    { schema: noQuerySchema, onRequest: authenticate },
    (request): AccountProfile => profileOf(accountIdOf(request)),
  );

  app.post(
    '/v1/account/bot',
    { schema: noQuerySchema, onRequest: authenticate },
    async (request): Promise<AccountProfile> => {
      const accountId = accountIdOf(request);
      if (profileOf(accountId).kind !== 'bot') {
        await sequencer.submit({ type: 'declareBot', accountId });
      }
      return profileOf(accountId);
    },
  );

  // Browsers do not tell a page why a WebSocket was refused. It can ask here.
  app.get(STREAM_PATH, (request, reply) => {
    limits.checkConnection(request.raw);
    if (!isStreamReady()) {
      throw unavailable();
    }
    void reply.header('upgrade', 'websocket');
    throw new ApiError(426, 'UPGRADE_REQUIRED', 'Connect with the WebSocket protocol');
  });

  const leaderboards = new Leaderboards(LEADERBOARD_MAX_AGE_MS);
  app.get('/v1/leaderboard', { schema: noQuerySchema }, (request, reply): Leaderboard => {
    if (request.headers.authorization !== undefined) {
      authenticate(request, reply, () => undefined);
    }
    return leaderboards.view(sequencer.state, sequencer.season, accountIds.get(request) ?? null);
  });

  app.get('/v1/seasons', { schema: noQuerySchema }, (): Seasons => ({
    current: sequencer.season,
    finished: sequencer.finishedSeasons.map(({ number, startedAt, endedAt }) => ({
      number,
      startedAt,
      endedAt,
    })),
  }));

  app.get<{ Params: { number: string } }>(
    '/v1/seasons/:number',
    { schema: seasonSchema },
    ({ params }): FinishedSeason => {
      const found = sequencer.finishedSeasons.find(({ number }) => number === Number(params.number));
      if (found === undefined) {
        throw new ApiError(404, 'NOT_FOUND', 'No result of such a season');
      }
      const { number, startedAt, endedAt, price, people, bots } = found;
      return { number, startedAt, endedAt, price, people, bots };
    },
  );

  app.get<{ Querystring: { limit?: string; after?: string } }>(
    '/v1/orders',
    { schema: openOrdersSchema, onRequest: authenticate },
    (request): { orders: OpenOrder[] } => {
      const { limit, after } = request.query;
      const orders = sequencer.state.exchange.openOrders(
        accountIdOf(request),
        parseLimit('limit', limit, 100, MAX_ORDERS_PER_PAGE),
        Number(after ?? 0),
      );
      return { orders };
    },
  );

  app.post<{ Body: OrderRequest }>(
    '/v1/orders',
    { schema: placeOrderSchema, onRequest: authenticate },
    async (request, reply) => {
      const { clientOrderId, type, side, price, quantity, season } = request.body;
      if ((type === 'market') !== (price === undefined)) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          type === 'market'
            ? 'body must NOT have property price for a market order'
            : `body must have required property price for a ${type} order`,
        );
      }
      // Nothing can end the season between this check and the submission.
      if (season !== undefined && season !== sequencer.season.number) {
        throw seasonEnded();
      }
      const { outcome, replayed } = await sequencer.submit({
        type: 'placeOrder',
        accountId: accountIdOf(request),
        clientOrderId,
        orderType: type,
        side,
        price: price ?? null,
        quantity,
      });
      if (replayed) {
        void reply.header('idempotent-replay', 'true');
      }
      if (outcome.type !== 'orderPlaced') {
        throw refusal(outcome);
      }
      const { rejection, ...placement } = outcome.placement;
      const { status } = placement;
      if (rejection !== null || status === 'rejected') {
        throw rejection === null ? new Error('Rejection has no reason') : toApiError(rejection);
      }
      const result: OrderResult = { ...placement, status };
      return reply.code(201).send(result);
    },
  );

  app.delete<{ Params: { orderId: string } }>(
    '/v1/orders/:orderId',
    { schema: cancelOrderSchema, onRequest: authenticate },
    async (request): Promise<CancelResult> => {
      const orderId = Number(request.params.orderId);
      if (!Number.isSafeInteger(orderId)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'params/orderId is out of range');
      }
      const { outcome } = await sequencer.submit({
        type: 'cancelOrder',
        accountId: accountIdOf(request),
        orderId,
      });
      if (outcome.type !== 'orderCancelled') {
        throw refusal(outcome);
      }
      return outcome.cancellation;
    },
  );
}

const REJECTION_STATUS: Partial<Record<RejectionCode, number>> = {
  ORDER_NOT_FOUND: 404,
  ORDER_NOT_OPEN: 409,
};

function toApiError({ code, message }: Rejection): ApiError {
  return new ApiError(REJECTION_STATUS[code] ?? 422, code, message);
}

function refusal(outcome: ServerOutcome): Error {
  return outcome.type === 'rejected'
    ? toApiError(outcome.rejection)
    : new Error(`Unexpected outcome ${outcome.type}`);
}

function parseLimit(
  name: string,
  text: string | undefined,
  fallback: number,
  max: number,
): number {
  const value = text === undefined ? fallback : Number(text);
  if (value < 1 || value > max) {
    throw new ApiError(400, 'VALIDATION_ERROR', `querystring/${name} must be from 1 to ${max}`);
  }
  return value;
}

function errorBody(code: string, message: string): ErrorBody {
  return { error: { code, message } };
}

function sendError(reply: FastifyReply, statusCode: number, code: string, message: string) {
  if (statusCode === 401) {
    void reply.header('www-authenticate', 'Bearer');
  }
  return reply.code(statusCode).send(errorBody(code, message));
}

/** Answers input that is not valid HTTP, for which no request object exists. */
function rejectMalformedRequest(_error: Error, socket: Socket): void {
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  const body = JSON.stringify(errorBody('BAD_REQUEST', 'Malformed HTTP request'));
  socket.end(
    'HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Type: application/json\r\n' +
      `Content-Length: ${body.length}\r\n\r\n${body}`,
  );
}

/** A token that the client chose for its new account, so that it can ask again. */
function chosenToken({ headers: { authorization } }: FastifyRequest): string | null {
  if (authorization === undefined) {
    return null;
  }
  const token = /^Bearer (.+)$/i.exec(authorization)?.[1] ?? '';
  if (!isToken(token)) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'An own token must be tf_ and 32 random bytes as base64url without padding',
    );
  }
  return token;
}
