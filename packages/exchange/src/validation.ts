import { MAX_PRICE, MAX_QUANTITY } from '@tickforge/engine';
import { rejection, type Rejection } from './errors.ts';

export const CLIENT_ORDER_ID_PATTERN = '^[A-Za-z0-9_-]{1,64}$';

const clientOrderIdPattern = new RegExp(CLIENT_ORDER_ID_PATTERN);

type Fields<Name extends string> = Readonly<Partial<Record<Name, unknown>>>;

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
}

export function isAmount(value: unknown): value is number {
  return isIntegerInRange(value, 0, Number.MAX_SAFE_INTEGER);
}

/**
 * Checks an order's shape and ranges. The fields are `unknown` because commands
 * may come from untyped sources such as a stored log.
 */
export function validateOrder(
  order: Fields<'clientOrderId' | 'orderType' | 'side' | 'price' | 'quantity'>,
): Rejection | null {
  const { clientOrderId, orderType, side, price, quantity } = order;

  if (typeof clientOrderId !== 'string' || !clientOrderIdPattern.test(clientOrderId)) {
    return rejection(
      'INVALID_CLIENT_ORDER_ID',
      'Client order ID must be 1 to 64 letters, digits, hyphens or underscores',
    );
  }
  if (orderType !== 'limit' && orderType !== 'ioc' && orderType !== 'market') {
    return rejection('INVALID_ORDER_TYPE', 'Order type must be limit, ioc or market');
  }
  if (side !== 'buy' && side !== 'sell') {
    return rejection('INVALID_SIDE', 'Side must be buy or sell');
  }
  if (!isIntegerInRange(quantity, 1, MAX_QUANTITY)) {
    return rejection('INVALID_QUANTITY', `Quantity must be an integer from 1 to ${MAX_QUANTITY}`);
  }
  if (orderType === 'market') {
    return price === null ? null : rejection('INVALID_PRICE', 'Market orders must not have a price');
  }
  if (!isIntegerInRange(price, 1, MAX_PRICE)) {
    return rejection('INVALID_PRICE', `Price must be an integer from 1 to ${MAX_PRICE}`);
  }
  // Rounding cannot hide an overflow: any product above the safe range is still
  // above it once rounded to the nearest double.
  if (!Number.isSafeInteger(price * quantity)) {
    return rejection(
      'NOTIONAL_TOO_LARGE',
      `Price times quantity must not exceed ${Number.MAX_SAFE_INTEGER}`,
    );
  }
  return null;
}
