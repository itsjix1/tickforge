import type { EngineError, EngineErrorCode } from './errors.ts';

export const MAX_PRICE = 1_000_000_000;

/**
 * Keeps the total quantity of a price level a safe integer: a Map holds at
 * most 2^24 open orders, and 2^24 * 500,000,000 < 2^53.
 */
export const MAX_QUANTITY = 500_000_000;

export function engineError(code: EngineErrorCode, message: string): EngineError {
  return { code, message };
}

function isIntegerInRange(value: unknown, max: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max;
}

export function isValidOrderId(value: unknown): value is number {
  return isIntegerInRange(value, Number.MAX_SAFE_INTEGER);
}

/**
 * Checks a command's shape and ranges. The input is `unknown` because commands
 * may come from untyped sources such as a parsed log.
 */
export function validateCommand(command: unknown): EngineError | null {
  if (typeof command !== 'object' || command === null) {
    return engineError('INVALID_COMMAND', 'Command must be an object');
  }
  const { type, orderId, side, price, quantity } = command as Readonly<Record<string, unknown>>;

  if (type !== 'limit' && type !== 'ioc' && type !== 'market' && type !== 'cancel') {
    return engineError('INVALID_COMMAND', 'Command type must be limit, ioc, market or cancel');
  }
  if (!isValidOrderId(orderId)) {
    return engineError('INVALID_ORDER_ID', 'Order ID must be a positive safe integer');
  }
  if (type === 'cancel') {
    return null;
  }
  if (side !== 'buy' && side !== 'sell') {
    return engineError('INVALID_SIDE', 'Side must be buy or sell');
  }
  if (type !== 'market' && !isIntegerInRange(price, MAX_PRICE)) {
    return engineError('INVALID_PRICE', `Price must be an integer from 1 to ${MAX_PRICE}`);
  }
  if (!isIntegerInRange(quantity, MAX_QUANTITY)) {
    return engineError('INVALID_QUANTITY', `Quantity must be an integer from 1 to ${MAX_QUANTITY}`);
  }
  return null;
}
