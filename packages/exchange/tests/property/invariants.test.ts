import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Exchange, type ExchangeCommand, type ExchangeSnapshot } from '../../src/index.ts';
import { commandLog, LARGE, SMALL } from '../support/arbitraries.ts';
import { Session } from '../support/commands.ts';
import { ReferenceExchange } from '../support/reference-exchange.ts';

const runs = { numRuns: 1_000 };
const ranges = [
  { name: 'small numbers', arbitrary: commandLog(SMALL) },
  { name: 'numbers near the limits', arbitrary: commandLog(LARGE) },
];

/** BigInt, so that the check itself cannot hide a rounding error. */
const sum = (values: readonly number[]) =>
  values.reduce((total, value) => total + BigInt(value), 0n);

function checkSnapshot(snapshot: ExchangeSnapshot): void {
  const { accounts } = snapshot;
  for (const { cash, asset, openOrders } of accounts) {
    for (const amount of [cash.available, cash.reserved, asset.available, asset.reserved]) {
      expect(Number.isSafeInteger(amount)).toBe(true);
      expect(amount).toBeGreaterThanOrEqual(0);
    }
    const buys = openOrders.filter((order) => order.side === 'buy');
    const sells = openOrders.filter((order) => order.side === 'sell');
    expect(BigInt(cash.reserved)).toBe(
      buys.reduce(
        (total, order) => total + BigInt(order.price) * BigInt(order.remainingQuantity),
        0n,
      ),
    );
    expect(BigInt(asset.reserved)).toBe(sum(sells.map((order) => order.remainingQuantity)));
  }
  expect(sum(accounts.flatMap(({ cash }) => [cash.available, cash.reserved]))).toBe(
    BigInt(snapshot.cashSupply),
  );
  expect(sum(accounts.flatMap(({ asset }) => [asset.available, asset.reserved]))).toBe(
    BigInt(snapshot.assetSupply),
  );

  const inBook = [...snapshot.engine.bids, ...snapshot.engine.asks]
    .flatMap((level) => level.orders.map((order) => [order.orderId, order.remaining] as const))
    .sort(([a], [b]) => a - b);
  const inAccounts = accounts
    .flatMap(({ openOrders }) =>
      openOrders.map((order) => [order.orderId, order.remainingQuantity] as const),
    )
    .sort(([a], [b]) => a - b);
  expect(inAccounts).toEqual(inBook);
}

describe.each(ranges)('with $name', ({ arbitrary }) => {
  it('conserves supply, keeps balances non-negative and reserves exactly for open orders', async () => {
    await fc.assert(
      fc.property(arbitrary, (log) => {
        const session = new Session();
        for (const command of log) {
          session.apply(command);
          checkSnapshot(session.exchange.snapshot());
        }
      }),
      { numRuns: 300 },
    );
  });

  it('replays a log to identical outcomes and state', async () => {
    const run = (log: readonly ExchangeCommand[]) => {
      const session = new Session(new Exchange());
      const outcomes = log.map((command) => session.apply(Object.freeze({ ...command })));
      return JSON.stringify({ outcomes, state: session.exchange.snapshot() });
    };
    await fc.assert(
      fc.property(arbitrary, (log) => {
        const stored = JSON.stringify(log);
        expect(run(JSON.parse(stored) as ExchangeCommand[])).toBe(run(log));
        expect(JSON.stringify(log)).toBe(stored);
      }),
      runs,
    );
  });
});

it('never lets an account trade with itself, except in old orders', async () => {
  let prevented = 0;
  let allowed = 0;
  await fc.assert(
    fc.property(commandLog(SMALL), (log) => {
      const session = new Session();
      for (const command of log) {
        const outcome = session.apply(command);
        if (outcome.type !== 'orderPlaced' || command.type !== 'placeOrder') {
          continue;
        }
        const { status, cancelReason } = outcome.placement;
        const isSelfTrade = outcome.executions.some(({ makerOrderId }) => {
          const maker = log[makerOrderId - 1];
          return maker?.type === 'placeOrder' && maker.accountId === command.accountId;
        });
        if (command.allowSelfTrade === true) {
          allowed += Number(isSelfTrade);
          expect(cancelReason).toBeUndefined();
        } else {
          prevented += Number(cancelReason === 'selfTrade');
          expect(isSelfTrade).toBe(false);
        }
        expect(cancelReason === undefined || status === 'cancelled').toBe(true);
      }
    }),
    runs,
  );
  expect(prevented).toBeGreaterThan(100);
  expect(allowed).toBeGreaterThan(100);
});

it('matches a naive reference model after every command', async () => {
  await fc.assert(
    fc.property(commandLog(SMALL), (log) => {
      const session = new Session();
      const reference = new ReferenceExchange();
      log.forEach((command, index) => {
        session.apply(command);
        reference.apply(index + 1, command);
        const { accounts } = session.exchange.snapshot();
        expect(accounts.map(({ accountId, cash, asset }) => ({ accountId, cash, asset }))).toEqual(
          reference.accounts(),
        );
        for (const { accountId, openOrders } of accounts) {
          expect(openOrders.map((order) => [order.orderId, order.remainingQuantity])).toEqual(
            reference.openOrders(accountId),
          );
        }
      });
    }),
    runs,
  );
});

it('changes nothing except the sequence when a command is rejected', async () => {
  await fc.assert(
    fc.property(commandLog(SMALL), (log) => {
      const session = new Session();
      for (const command of log) {
        const before = session.exchange.snapshot();
        if (session.apply(command).type === 'rejected') {
          expect(session.exchange.snapshot()).toEqual({
            ...before,
            lastSequence: before.lastSequence + 1,
          });
        }
      }
    }),
    { numRuns: 300 },
  );
});
