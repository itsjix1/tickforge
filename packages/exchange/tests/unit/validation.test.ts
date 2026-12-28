import { describe, expect, it } from 'vitest';
import {
  Exchange,
  InvariantError,
  MAX_PRICE,
  MAX_QUANTITY,
  MAX_RECENT_TRADES,
  type ExchangeCommand,
} from '../../src/index.ts';
import { cancelOrder, createAccount, placeOrder, rejectionCode, Session } from '../support/commands.ts';

describe('order validation', () => {
  const valid = placeOrder(1, 'a', 'limit', 'buy', 5, 5);

  it.each([
    ['clientOrderId', '', 'INVALID_CLIENT_ORDER_ID'],
    ['clientOrderId', 'a'.repeat(65), 'INVALID_CLIENT_ORDER_ID'],
    ['clientOrderId', 'white space', 'INVALID_CLIENT_ORDER_ID'],
    ['clientOrderId', 7, 'INVALID_CLIENT_ORDER_ID'],
    ['orderType', 'stop', 'INVALID_ORDER_TYPE'],
    ['side', 'hold', 'INVALID_SIDE'],
    ['price', 0, 'INVALID_PRICE'],
    ['price', 1.5, 'INVALID_PRICE'],
    ['price', null, 'INVALID_PRICE'],
    ['price', MAX_PRICE + 1, 'INVALID_PRICE'],
    ['quantity', 0, 'INVALID_QUANTITY'],
    ['quantity', '5', 'INVALID_QUANTITY'],
    ['quantity', Number.NaN, 'INVALID_QUANTITY'],
    ['quantity', MAX_QUANTITY + 1, 'INVALID_QUANTITY'],
  ])('rejects %s = %j', (field, value, code) => {
    const session = new Session();
    session.open(1_000, 1_000);
    const outcome = session.apply({ ...valid, [field]: value });
    expect(rejectionCode(outcome)).toBe(code);
    expect(session.balances(1)).toEqual([1_000, 0, 1_000, 0]);
  });

  it('rejects a market order with a price', () => {
    const session = new Session();
    session.open(1_000, 0);
    expect(rejectionCode(session.apply(placeOrder(1, 'a', 'market', 'buy', 5, 5)))).toBe(
      'INVALID_PRICE',
    );
  });

  it('bounds price times quantity to safe integers', () => {
    const price = 90_071_993;
    const largest = Math.floor(Number.MAX_SAFE_INTEGER / price);
    const session = new Session();
    const account = session.open(Number.MAX_SAFE_INTEGER, 0);

    expect(session.place(account, 'limit', 'buy', price, largest + 1).rejection?.code).toBe(
      'NOTIONAL_TOO_LARGE',
    );
    expect(session.place(account, 'limit', 'buy', price, largest).status).toBe('open');
    expect(session.balances(account)[1]).toBe(price * largest);
  });

  it('rejects orders and cancels for unknown accounts', () => {
    const session = new Session();
    expect(rejectionCode(session.apply(valid))).toBe('ACCOUNT_NOT_FOUND');
    expect(rejectionCode(session.apply(cancelOrder(1, 1)))).toBe('ORDER_NOT_FOUND');
  });

  it('rejects unknown commands', () => {
    const outcome = new Session().apply({ type: 'withdraw' } as unknown as ExchangeCommand);
    expect(rejectionCode(outcome)).toBe('INVALID_COMMAND');
  });
});

describe('accounts', () => {
  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])('rejects an opening balance of %d', (amount) => {
    const session = new Session();
    expect(rejectionCode(session.apply(createAccount(amount, 0)))).toBe('INVALID_AMOUNT');
    expect(rejectionCode(session.apply(createAccount(0, amount)))).toBe('INVALID_AMOUNT');
  });

  it('keeps the total supply a safe integer', () => {
    const session = new Session();
    session.open(Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER);
    expect(rejectionCode(session.apply(createAccount(2, 0)))).toBe('SUPPLY_EXCEEDED');
    expect(rejectionCode(session.apply(createAccount(0, 1)))).toBe('SUPPLY_EXCEEDED');
    expect(rejectionCode(session.apply(createAccount(1, 0)))).toBeNull();
  });
});

it('stops accepting accounts and orders at its capacity', () => {
  const session = new Session(new Exchange({ maxAccounts: 1, maxOrders: 1 }));
  const account = session.open(100, 0);
  session.place(account, 'limit', 'buy', 1, 1);

  expect(rejectionCode(session.apply(createAccount(1, 1)))).toBe('CAPACITY_REACHED');
  expect(rejectionCode(session.apply(placeOrder(account, 'b', 'limit', 'buy', 1, 1)))).toBe(
    'CAPACITY_REACHED',
  );
  expect(session.exchange.findPlacement(account, 'b')).toBeNull();
});

it('refuses a log with a gap or a repeated sequence', () => {
  const exchange = new Exchange();
  const command = createAccount(1, 1);
  exchange.apply({ sequence: 1, timestamp: 0, command });
  expect(() => exchange.apply({ sequence: 3, timestamp: 0, command })).toThrow(InvariantError);
  expect(() => exchange.apply({ sequence: 1, timestamp: 0, command })).toThrow(InvariantError);
});

it('keeps a bounded list of recent trades, newest first', () => {
  const session = new Session();
  const seller = session.open(0, 1_000_000);
  const buyer = session.open(1_000_000, 0);
  for (let i = 0; i < 2_500; i += 1) {
    session.place(seller, 'limit', 'sell', 10, 1);
    session.place(buyer, 'limit', 'buy', 10, 1);
  }
  const trades = session.exchange.recentTrades(Number.POSITIVE_INFINITY);
  expect(trades).toHaveLength(MAX_RECENT_TRADES);
  expect(trades[0]).toEqual({
    tradeId: 2_500,
    price: 10,
    quantity: 1,
    takerSide: 'buy',
    timestamp: 50_020,
  });
  expect(trades.at(-1)?.tradeId).toBe(1_501);
  expect(session.exchange.recentTrades(2).map((trade) => trade.tradeId)).toEqual([2_500, 2_499]);
  expect(session.exchange.recentTrades(0)).toEqual([]);
});

it('pages through open orders', () => {
  const session = new Session();
  const account = session.open(100, 0);
  const ids = [1, 2, 3].map((price) => session.place(account, 'limit', 'buy', price, 1).orderId);
  const page = (limit: number, after?: number) =>
    session.exchange.openOrders(account, limit, after).map((order) => order.orderId);

  expect(page(2)).toEqual(ids.slice(0, 2));
  expect(page(2, ids[1])).toEqual(ids.slice(2));
  expect(page(2, ids[2])).toEqual([]);
});
