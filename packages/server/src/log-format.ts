import type {
  CancelOrderCommand,
  CreateAccountCommand,
  PlaceOrderCommand,
} from '@tickforge/exchange';

/**
 * Version written to new log rows. Older versions must stay readable and must
 * keep the result that they had when they were written:
 *
 * 1. An account could trade with itself.
 * 2. An order that would trade with its own account is cancelled instead.
 */
export const LOG_VERSION = 2;

export interface CreateAccountLogCommand extends CreateAccountCommand {
  /** SHA-256 of the API token, in hex. The token itself is never stored. */
  readonly tokenHash: string;
}

/**
 * Labels an account as a bot. It does not concern the exchange. Accounts without
 * this entry, such as all those in older logs, count as people.
 */
export interface DeclareBotLogCommand {
  readonly type: 'declareBot';
  readonly accountId: number;
}

/**
 * Carries an account over into a new season with a new opening balance. Only the
 * first entries of a season are of this kind.
 */
export interface RestoreAccountLogCommand {
  readonly type: 'restoreAccount';
  readonly accountId: number;
  readonly cash: number;
  readonly asset: number;
  readonly tokenHash: string;
  readonly isBot: boolean;
}

export type LogCommand =
  | CreateAccountLogCommand
  | PlaceOrderCommand
  | CancelOrderCommand
  | DeclareBotLogCommand
  | RestoreAccountLogCommand;

export interface LogEntry {
  readonly sequence: number;
  readonly timestamp: number;
  readonly command: LogCommand;
}

/** The stored log cannot be read, so the state cannot be rebuilt from it. */
export class CorruptLogError extends Error {
  override readonly name = 'CorruptLogError';
}

/** Lists each field explicitly, so that nothing else can end up in the log. */
export function encodeCommand(command: LogCommand): string {
  switch (command.type) {
    case 'createAccount': {
      const { type, cash, asset, tokenHash } = command;
      return JSON.stringify({ type, cash, asset, tokenHash });
    }
    case 'placeOrder': {
      const { type, accountId, clientOrderId, orderType, side, price, quantity } = command;
      return JSON.stringify({ type, accountId, clientOrderId, orderType, side, price, quantity });
    }
    case 'cancelOrder': {
      const { type, accountId, orderId } = command;
      return JSON.stringify({ type, accountId, orderId });
    }
    case 'declareBot': {
      const { type, accountId } = command;
      return JSON.stringify({ type, accountId });
    }
    case 'restoreAccount': {
      const { type, accountId, cash, asset, tokenHash, isBot } = command;
      return JSON.stringify({ type, accountId, cash, asset, tokenHash, isBot });
    }
  }
}

const isInteger = (value: unknown) => Number.isSafeInteger(value);
const isBoolean = (value: unknown) => typeof value === 'boolean';
const isString = (value: unknown) => typeof value === 'string';

const FIELDS: Record<LogCommand['type'], Record<string, (value: unknown) => boolean>> = {
  createAccount: { cash: isInteger, asset: isInteger, tokenHash: isString },
  placeOrder: {
    accountId: isInteger,
    clientOrderId: isString,
    orderType: isString,
    side: isString,
    price: (value) => value === null || isInteger(value),
    quantity: isInteger,
  },
  cancelOrder: { accountId: isInteger, orderId: isInteger },
  declareBot: { accountId: isInteger },
  restoreAccount: {
    accountId: isInteger,
    cash: isInteger,
    asset: isInteger,
    tokenHash: isString,
    isBot: isBoolean,
  },
};

const isCommandType = (type: unknown): type is LogCommand['type'] =>
  typeof type === 'string' && Object.hasOwn(FIELDS, type);

export function decodeCommand(version: number, payload: unknown): LogCommand {
  if (version !== 1 && version !== LOG_VERSION) {
    throw new CorruptLogError(`Unsupported log version ${version}`);
  }
  if (typeof payload !== 'object' || payload === null) {
    throw new CorruptLogError('Payload is not an object');
  }
  const command = payload as Readonly<Record<string, unknown>>;
  const { type } = command;
  if (!isCommandType(type)) {
    throw new CorruptLogError('Unknown command type');
  }
  for (const [name, isValid] of Object.entries(FIELDS[type])) {
    if (!isValid(command[name])) {
      throw new CorruptLogError(`Invalid ${name} in ${type}`);
    }
  }
  const decoded = command as unknown as LogCommand;
  return version === 1 && decoded.type === 'placeOrder'
    ? { ...decoded, allowSelfTrade: true }
    : decoded;
}
