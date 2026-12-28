import { CLIENT_ORDER_ID_PATTERN, MAX_PRICE, MAX_QUANTITY } from '@tickforge/exchange';
import { CANDLE_INTERVALS } from '@tickforge/protocol';

export const MAX_CANDLES_PER_PAGE = 1_000;
export const MAX_TRADES = 1_000;
export const MAX_ORDERS_PER_PAGE = 1_000;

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
      season: { type: 'integer', minimum: 1 },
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
export const seasonSchema = {
  params: { type: 'object', required: ['number'], properties: { number: integerText } },
};
export const openOrdersSchema = query('limit', 'after');
export const bookSchema = query('levels');
export const tradesSchema = query('limit');
export const candlesSchema = {
  querystring: {
    type: 'object',
    additionalProperties: false,
    required: ['interval'],
    properties: {
      interval: { enum: Object.keys(CANDLE_INTERVALS) },
      limit: integerText,
      before: integerText,
    },
  },
};
export const noQuerySchema = query();
