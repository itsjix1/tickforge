import { describe, expect, it } from 'vitest';
import { cancelOrder, placeOrder, rejectionCode, Session } from '../support/commands.ts';

describe('reservations', () => {
  it('reserves cash for a resting buy and assets for a resting sell', () => {
    const session = new Session();
    const buyer = session.open(1_000, 0);
    const seller = session.open(0, 50);

    expect(session.place(buyer, 'limit', 'buy', 10, 30).status).toBe('open');
    expect(session.place(seller, 'limit', 'sell', 11, 20).status).toBe('open');

    expect(session.balances(buyer)).toEqual([700, 300, 0, 0]);
    expect(session.balances(seller)).toEqual([0, 0, 30, 20]);
  });

  it('refuses orders above the available balance and remembers the refusal', () => {
    const session = new Session();
    const account = session.open(100, 5);

    expect(session.place(account, 'limit', 'buy', 10, 10).rejection).toBeNull();
    expect(session.place(account, 'limit', 'buy', 1, 1, 'poor').rejection?.code).toBe(
      'INSUFFICIENT_CASH',
    );
    expect(session.place(account, 'ioc', 'sell', 1, 6).rejection?.code).toBe('INSUFFICIENT_ASSET');
    expect(session.balances(account)).toEqual([0, 100, 5, 0]);
    expect(session.exchange.findPlacement(account, 'poor')?.status).toBe('rejected');
  });

  it('returns the whole reservation on cancel', () => {
    const session = new Session();
    const account = session.open(1_000, 50);
    const buy = session.place(account, 'limit', 'buy', 10, 30);
    const sell = session.place(account, 'limit', 'sell', 11, 20);

    session.apply(cancelOrder(account, buy.orderId));
    session.apply(cancelOrder(account, sell.orderId));

    expect(session.balances(account)).toEqual([1_000, 0, 50, 0]);
  });
});

describe('settlement', () => {
  it('returns price improvement to the buyer', () => {
    const session = new Session();
    const seller = session.open(0, 10);
    const buyer = session.open(1_000, 0);
    session.place(seller, 'limit', 'sell', 90, 4);

    const placement = session.place(buyer, 'limit', 'buy', 100, 10);

    expect(placement).toMatchObject({
      status: 'open',
      filledQuantity: 4,
      fills: [{ tradeId: 1, price: 90, quantity: 4 }],
    });
    // Reserved 1000; 4 filled at 90 instead of 100; 6 still reserved at 100.
    expect(session.balances(buyer)).toEqual([40, 600, 4, 0]);
    expect(session.balances(seller)).toEqual([360, 0, 6, 0]);
  });

  it('pays the seller the better resting price', () => {
    const session = new Session();
    const buyer = session.open(1_000, 0);
    const seller = session.open(0, 10);
    session.place(buyer, 'limit', 'buy', 100, 5);
    session.place(seller, 'limit', 'sell', 80, 5);

    expect(session.balances(buyer)).toEqual([500, 0, 5, 0]);
    expect(session.balances(seller)).toEqual([500, 0, 5, 0]);
  });

  it('releases the unfilled remainder of IOC and market orders', () => {
    const session = new Session();
    const maker = session.open(100, 10);
    const taker = session.open(1_000, 10);
    session.place(maker, 'limit', 'sell', 10, 4);

    const ioc = session.place(taker, 'ioc', 'buy', 12, 9);
    expect([ioc.status, ioc.filledQuantity]).toEqual(['cancelled', 4]);
    expect(session.balances(taker)).toEqual([960, 0, 14, 0]);

    session.place(maker, 'limit', 'buy', 5, 3);
    const market = session.place(taker, 'market', 'sell', null, 7);
    expect([market.status, market.filledQuantity]).toEqual(['cancelled', 3]);
    expect(session.balances(taker)).toEqual([975, 0, 11, 0]);
  });
});

it('reports each trade with its resting order and the state of every order', () => {
  const session = new Session();
  const maker = session.open(0, 10);
  const taker = session.open(1_000, 0);
  const first = session.place(maker, 'limit', 'sell', 10, 3, 'first').orderId;
  const second = session.place(maker, 'limit', 'sell', 11, 3, 'second').orderId;

  const outcome = session.apply(placeOrder(taker, 'buy', 'limit', 'buy', 11, 4));

  expect(outcome).toMatchObject({
    executions: [
      { makerOrderId: first, trade: { tradeId: 1, price: 10, quantity: 3, takerSide: 'buy' } },
      { makerOrderId: second, trade: { tradeId: 2, price: 11, quantity: 1, takerSide: 'buy' } },
    ],
  });
  expect(session.exchange.lastTradeId).toBe(2);
  expect(session.exchange.order(first)?.remainingQuantity).toBe(0);
  expect(session.exchange.order(second)).toEqual({
    orderId: second,
    accountId: maker,
    clientOrderId: 'second',
    side: 'sell',
    price: 11,
    quantity: 3,
    remainingQuantity: 2,
  });
  expect(session.exchange.order(999)).toBeNull();
});

describe('market buys', () => {
  const setup = (cash: number) => {
    const session = new Session();
    const maker = session.open(0, 100);
    session.place(maker, 'limit', 'sell', 10, 5);
    session.place(maker, 'limit', 'sell', 20, 5);
    return { session, taker: session.open(cash, 0) };
  };

  it('fills when the exact cost against the book is affordable', () => {
    const { session, taker } = setup(110);
    expect(session.place(taker, 'market', 'buy', null, 8).status).toBe('filled');
    expect(session.balances(taker)).toEqual([0, 0, 8, 0]);
  });

  it('is rejected as a whole when one unit of cash is missing', () => {
    const { session, taker } = setup(109);
    expect(session.place(taker, 'market', 'buy', null, 8).rejection?.code).toBe(
      'INSUFFICIENT_CASH',
    );
    expect(session.balances(taker)).toEqual([109, 0, 0, 0]);
    expect(session.exchange.depth(5).asks.map((level) => level.quantity)).toEqual([5, 5]);
  });

  it('costs only what the book can fill', () => {
    const { session, taker } = setup(150);
    const placement = session.place(taker, 'market', 'buy', null, 1_000);
    expect([placement.status, placement.filledQuantity]).toEqual(['cancelled', 10]);
    expect(session.balances(taker)).toEqual([0, 0, 10, 0]);
  });

  it('is cancelled without cost on an empty book', () => {
    const session = new Session();
    const account = session.open(0, 0);
    expect(session.place(account, 'market', 'buy', null, 5)).toMatchObject({
      status: 'cancelled',
      filledQuantity: 0,
    });
  });
});

describe('self-trade prevention', () => {
  const setup = () => {
    const session = new Session();
    const [account, other] = [session.open(1_000, 10), session.open(0, 10)];
    session.place(other, 'limit', 'sell', 40, 2);
    const own = session.place(account, 'limit', 'sell', 50, 4);
    session.place(other, 'limit', 'sell', 50, 5);
    return { session, account, own };
  };

  it.each(['limit', 'ioc', 'market'] as const)('cancels the rest of a %s buy', (type) => {
    const { session, account, own } = setup();

    const buy = session.place(account, type, 'buy', type === 'market' ? null : 60, 9);

    expect(buy).toMatchObject({
      status: 'cancelled',
      cancelReason: 'selfTrade',
      filledQuantity: 2,
      fills: [{ price: 40, quantity: 2 }],
    });
    expect(session.balances(account)).toEqual([920, 0, 8, 4]);
    expect(session.exchange.openOrders(account, 10).map(({ orderId }) => orderId)).toEqual([
      own.orderId,
    ]);
    expect(session.exchange.findPlacement(account, buy.clientOrderId)).toEqual(buy);
  });

  it('cancels a sell that would trade with an own buy', () => {
    const session = new Session();
    const account = session.open(100, 10);
    session.place(account, 'limit', 'buy', 10, 10);
    expect(session.place(account, 'limit', 'sell', 9, 3)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'selfTrade',
      filledQuantity: 0,
    });
    expect(session.balances(account)).toEqual([0, 100, 10, 0]);
  });

  it('asks a market buy to pay only for what comes before the own order', () => {
    const session = new Session();
    const [account, other] = [session.open(80, 10), session.open(0, 10)];
    session.place(other, 'limit', 'sell', 40, 2);
    session.place(account, 'limit', 'sell', 50, 4);
    expect(session.place(account, 'market', 'buy', null, 5)).toMatchObject({
      status: 'cancelled',
      filledQuantity: 2,
    });
  });

  it('gives no reason if there was simply nothing left to trade with', () => {
    const { session, account } = setup();
    const placement = session.place(account, 'ioc', 'buy', 45, 9);
    expect(placement.status).toBe('cancelled');
    expect(placement).not.toHaveProperty('cancelReason');
  });
});

describe('orders from before self-trades were prevented', () => {
  const place = (
    session: Session,
    account: number,
    type: 'limit' | 'ioc' | 'market',
    price: number | null,
  ) => {
    const command = placeOrder(account, 'old', type, 'buy', price, 4);
    const outcome = session.apply({ ...command, allowSelfTrade: true });
    return outcome.type === 'orderPlaced' ? outcome.placement : null;
  };

  it.each(['limit', 'ioc', 'market'] as const)('leaves totals unchanged for a %s buy', (type) => {
    const session = new Session();
    const account = session.open(1_000, 10);
    session.place(account, 'limit', 'sell', 50, 4);

    const buy = place(session, account, type, type === 'market' ? null : 60);

    expect(buy).toMatchObject({ status: 'filled', filledQuantity: 4 });
    expect(session.balances(account)).toEqual([1_000, 0, 10, 0]);
    expect(session.exchange.openOrders(account, 10)).toEqual([]);
  });

  it('still require the cash up front', () => {
    const session = new Session();
    const account = session.open(199, 10);
    session.place(account, 'limit', 'sell', 50, 4);
    expect(place(session, account, 'market', null)?.rejection?.code).toBe('INSUFFICIENT_CASH');
  });
});

describe('cancel', () => {
  it('is allowed only for the owner and does not reveal other orders', () => {
    const session = new Session();
    const owner = session.open(100, 0);
    const other = session.open(100, 0);
    const { orderId } = session.place(owner, 'limit', 'buy', 10, 5);

    const foreign = session.apply(cancelOrder(other, orderId));
    const missing = session.apply(cancelOrder(other, 999));

    expect([rejectionCode(foreign), rejectionCode(missing)]).toEqual([
      'ORDER_NOT_FOUND',
      'ORDER_NOT_FOUND',
    ]);
    expect(session.exchange.openOrders(owner, 10)).toHaveLength(1);
    expect(session.apply(cancelOrder(owner, orderId))).toEqual({
      type: 'orderCancelled',
      cancellation: { orderId, cancelledQuantity: 5 },
    });
  });

  it('reports orders that are no longer open', () => {
    const session = new Session();
    const account = session.open(100, 10);
    const cancelled = session.place(account, 'limit', 'buy', 1, 5);
    session.apply(cancelOrder(account, cancelled.orderId));
    const filled = session.place(account, 'limit', 'buy', 2, 5);
    session.place(session.open(0, 5), 'limit', 'sell', 2, 5);

    for (const { orderId } of [cancelled, filled]) {
      expect(rejectionCode(session.apply(cancelOrder(account, orderId)))).toBe('ORDER_NOT_OPEN');
    }
  });

  it('releases only the unfilled part of a partly filled order', () => {
    const session = new Session();
    const buyer = session.open(100, 0);
    const seller = session.open(0, 10);
    const { orderId } = session.place(buyer, 'limit', 'buy', 10, 10);
    session.place(seller, 'market', 'sell', null, 3);

    expect(session.apply(cancelOrder(buyer, orderId))).toMatchObject({
      cancellation: { cancelledQuantity: 7 },
    });
    expect(session.balances(buyer)).toEqual([70, 0, 3, 0]);
  });
});

it('accepts a client order ID once per account', () => {
  const session = new Session();
  const first = session.open(100, 0);
  const second = session.open(100, 0);
  const original = session.place(first, 'limit', 'buy', 1, 1, 'same');

  const repeat = session.apply(placeOrder(first, 'same', 'limit', 'buy', 1, 1));

  expect(rejectionCode(repeat)).toBe('DUPLICATE_CLIENT_ORDER_ID');
  expect(session.exchange.findPlacement(first, 'same')).toEqual(original);
  expect(session.exchange.openOrders(first, 10)).toHaveLength(1);
  expect(session.place(second, 'limit', 'buy', 1, 1, 'same').status).toBe('open');
});
