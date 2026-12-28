/** An error that is safe to show to API clients. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly statusCode: number;
  readonly code: string;
  /** Sent as `Retry-After`. `null` if waiting does not help. */
  readonly retryAfterSeconds: number | null;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    retryAfterSeconds: number | null = statusCode === 503 ? 1 : null,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The command was not executed and can be sent again. */
export const unavailable = () =>
  new ApiError(503, 'UNAVAILABLE', 'The exchange is not accepting commands; nothing was executed');

/** The command was not executed and can be sent again. */
export const queueFull = () =>
  new ApiError(503, 'QUEUE_FULL', 'Too many commands are waiting; nothing was executed');

export const outcomeUnknown = () =>
  new ApiError(
    503,
    'OUTCOME_UNKNOWN',
    'The command may or may not have been executed; ' +
      'retry an order with the same client order ID to find out',
  );

export const seasonEnded = () =>
  new ApiError(409, 'SEASON_ENDED', 'That season has ended; this request was not executed');

export const clientOrderIdConflict = () =>
  new ApiError(
    409,
    'CLIENT_ORDER_ID_CONFLICT',
    'The client order ID was already used for a different order',
  );
