import * as fc from 'fast-check';
import type { ExchangeCommand } from '../../src/index.ts';
import { cancelOrder, createAccount, placeOrder } from './commands.ts';

const ACCOUNTS = 3;

const side = fc.constantFrom('buy' as const, 'sell' as const);
/** Includes one account that does not exist. */
const accountId = fc.integer({ min: 1, max: ACCOUNTS + 1 });

interface Ranges {
  readonly maxPrice: number;
  readonly maxQuantity: number;
  readonly maxCash: number;
  readonly maxAsset: number;
}

/** Small numbers, so that orders often match, fill completely or lack funds. */
export const SMALL: Ranges = { maxPrice: 12, maxQuantity: 20, maxCash: 600, maxAsset: 60 };

/** Numbers around the limits of price, quantity and total supply. */
export const LARGE: Ranges = {
  maxPrice: 1_000_000_000,
  maxQuantity: 500_000_000,
  maxCash: Math.floor(Number.MAX_SAFE_INTEGER / ACCOUNTS),
  maxAsset: Math.floor(Number.MAX_SAFE_INTEGER / ACCOUNTS),
};

/**
 * Logs that open accounts and then mix orders, cancels and reused IDs. Orders from
 * before self-trades were prevented are mixed with new ones.
 */
export const commandLog = ({ maxPrice, maxQuantity, maxCash, maxAsset }: Ranges) => {
  const price = fc.integer({ min: 1, max: maxPrice });
  const quantity = fc.integer({ min: 1, max: maxQuantity });
  type Draft = (sequence: number) => ExchangeCommand;

  const priced = fc
    .record({ accountId, type: fc.constantFrom('limit', 'limit', 'ioc'), side, price, quantity })
    .map((order): Draft => (sequence) =>
      placeOrder(
        order.accountId,
        `id-${sequence}`,
        order.type,
        order.side,
        order.price,
        order.quantity,
      ),
    );
  const market = fc
    .record({ accountId, side, quantity })
    .map((order): Draft => (sequence) =>
      placeOrder(
        order.accountId,
        `id-${sequence}`,
        'market',
        order.side,
        null,
        order.quantity,
      ),
    );
  const reusedId = fc
    .record({ accountId, side, price, quantity, id: fc.integer({ min: 1, max: 30 }) })
    .map((order): Draft => () =>
      placeOrder(
        order.accountId,
        `id-${order.id}`,
        'limit',
        order.side,
        order.price,
        order.quantity,
      ),
    );
  const cancel = fc
    .record({ accountId, ratio: fc.double({ min: 0, max: 1, noNaN: true }) })
    .map((target): Draft => (sequence) =>
      cancelOrder(target.accountId, 1 + Math.floor(target.ratio * sequence)),
    );

  const openings = fc.array(
    fc
      .record({
        cash: fc.integer({ min: 0, max: maxCash }),
        asset: fc.integer({ min: 0, max: maxAsset }),
      })
      .map((funds) => createAccount(funds.cash, funds.asset)),
    { minLength: ACCOUNTS, maxLength: ACCOUNTS },
  );
  const activity = fc.array(
    fc.record({
      draft: fc.oneof(
        { weight: 12, arbitrary: priced },
        { weight: 3, arbitrary: market },
        { weight: 1, arbitrary: reusedId },
        { weight: 5, arbitrary: cancel },
      ),
      isOld: fc.boolean(),
    }),
    { maxLength: 100, size: 'max' },
  );
  return fc.tuple(openings, activity).map(([accounts, drafts]) => [
    ...accounts,
    ...drafts.map(({ draft, isOld }, index): ExchangeCommand => {
      const command = draft(accounts.length + index + 1);
      return command.type === 'placeOrder' && isOld
        ? { ...command, allowSelfTrade: true }
        : command;
    }),
  ]);
};
