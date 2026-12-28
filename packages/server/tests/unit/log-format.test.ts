import { describe, expect, it } from 'vitest';
import {
  CorruptLogError,
  decodeCommand,
  encodeCommand,
  LOG_VERSION,
  type LogCommand,
} from '../../src/log-format.ts';

const order: LogCommand = {
  type: 'placeOrder',
  accountId: 1,
  clientOrderId: 'a',
  orderType: 'limit',
  side: 'buy',
  price: 5,
  quantity: 6,
};
const commands: LogCommand[] = [
  { type: 'createAccount', cash: 1, asset: Number.MAX_SAFE_INTEGER, tokenHash: 'ab' },
  order,
  { ...order, orderType: 'market', price: null },
  { type: 'cancelOrder', accountId: 1, orderId: 2 },
  { type: 'declareBot', accountId: 1 },
];

describe('log format', () => {
  it.each(commands)('restores $type', (command) => {
    expect(decodeCommand(LOG_VERSION, JSON.parse(encodeCommand(command)))).toEqual(command);
  });

  it('writes known fields only', () => {
    const extended = { ...order, token: 'secret' };
    expect(encodeCommand(extended)).not.toContain('secret');
  });

  it.each([
    [LOG_VERSION + 1, order],
    [LOG_VERSION, null],
    [LOG_VERSION, 'text'],
    [LOG_VERSION, { type: 'withdraw' }],
    [LOG_VERSION, { ...order, quantity: '6' }],
    [LOG_VERSION, { ...order, price: undefined }],
    [LOG_VERSION, { type: 'createAccount', cash: 1, asset: 1 }],
    [LOG_VERSION, { type: 'declareBot' }],
  ])('refuses version %i with payload %j', (version, payload) => {
    expect(() => decodeCommand(version, payload)).toThrow(CorruptLogError);
  });
});
