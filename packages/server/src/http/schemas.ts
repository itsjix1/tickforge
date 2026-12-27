import { CLIENT_ORDER_ID_PATTERN, MAX_PRICE, MAX_QUANTITY } from '@tickforge/exchange';
import type { OrderType, Side } from '@tickforge/exchange';

export const MAX_BOOK_LEVELS = 100;
export const MAX_TRADES = 1_000;
export const MAX_ORDERS_PER_PAGE = 1_000;

export interface PlaceOrderBody {
  readonly clientOrderId: string;
  readonly type: OrderType;
  readonly side: Side;
  readonly price?: number;
  readonly quantity: number;
}

export const placeOrderSchema = {
  body: {
    type: 'object',
    additionalProperties: false,
    required: ['clientOrderId', 'type', 'side', 'quantity'],
    properties: {
      clientOrderId: { type: 'string', pattern: CLIENT_ORDER_ID_PATTERN },
      type: { enum: ['limit', 'ioc', 'market'] },
      side: { enum: ['buy', 'sell'] },
      price: { type: 'integer', minimum: 1, maximum: MAX_PRICE },
      quantity: { type: 'integer', minimum: 1, maximum: MAX_QUANTITY },
    },
  },
};

/** Sixteen digits cover every safe integer; the exchange checks the rest. */
const integerText = { type: 'string', pattern: '^[0-9]{1,16}$' };

const query = (...names: string[]) => ({
  querystring: {
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(names.map((name) => [name, integerText])),
  },
});

export const cancelOrderSchema = {
  params: { type: 'object', required: ['orderId'], properties: { orderId: integerText } },
};
export const openOrdersSchema = query('limit', 'after');
export const bookSchema = query('levels');
export const tradesSchema = query('limit');
export const noQuerySchema = query();
