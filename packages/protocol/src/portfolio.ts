import type { Account } from './market.ts';

/** Bots declare themselves. Everybody else counts as a person. */
export type AccountKind = 'person' | 'bot';

/** What an account started the current season with. */
export interface OpeningBalance {
  readonly cash: number;
  readonly asset: number;
  /**
   * Price of the last trade when the account was opened. If there had been none,
   * the price of the first trade afterwards, and `null` until then.
   */
  readonly price: number | null;
  /** Reference price at the same moment, at which the opening value is measured. */
  readonly referencePrice: number | null;
  /** Milliseconds since the Unix epoch, as recorded in the command log. */
  readonly timestamp: number;
}

export interface AccountProfile {
  readonly accountId: number;
  /** Assigned by the server and unique. It never changes. */
  readonly name: string;
  readonly kind: AccountKind;
  readonly opening: OpeningBalance;
}

export interface LeaderboardEntry {
  /** From 1. Accounts with the same return share a rank. */
  readonly rank: number;
  readonly name: string;
  /** Return since the account was opened, in hundredths of a percent. */
  readonly returnBps: number;
}

/** The current season. At its end the market starts again with new balances. */
export interface Season {
  /** From 1. */
  readonly number: number;
  /** Milliseconds since the Unix epoch, like all times. */
  readonly startedAt: number;
  /** `null` if seasons do not end at a certain time. */
  readonly endsAt: number | null;
  /**
   * Commands until the log is full, which ends the season as well. `null` if there
   * is no such limit.
   */
  readonly commandsLeft: number | null;
}

/** The final leaderboard of a season, or the current one. Best return first. */
export interface FinalLeaderboard {
  /**
   * Reference price, at which all assets are valued: the median price of the last
   * 5,000 units traded. One small trade cannot set it.
   */
  readonly price: number | null;
  readonly people: readonly LeaderboardEntry[];
  readonly bots: readonly LeaderboardEntry[];
}

export interface FinishedSeason extends FinalLeaderboard {
  readonly number: number;
  readonly startedAt: number;
  readonly endedAt: number;
}

export interface Seasons {
  readonly current: Season;
  /** The latest seasons, newest first. */
  readonly finished: readonly Pick<FinishedSeason, 'number' | 'startedAt' | 'endedAt'>[];
}

/** Contains only accounts that have traded in this season. */
export interface Leaderboard extends FinalLeaderboard {
  readonly season: Season;
  /** Own entry of an authenticated request, also if it is not in the lists. */
  readonly you: (LeaderboardEntry & { readonly kind: AccountKind }) | null;
}

export interface Performance {
  readonly value: bigint;
  readonly openingValue: bigint;
  readonly profit: bigint;
  /** In hundredths of a percent, rounded towards zero. */
  readonly returnBps: number;
}

/**
 * Compares an account with its opening balance, both at the reference price of
 * their time. The amounts are exact: their sums can exceed the safe integer range,
 * hence `bigint`.
 *
 * Returns `null` as long as there is no price, and for an opening value of zero.
 */
export function performanceOf(
  { cash, asset }: Pick<Account, 'cash' | 'asset'>,
  opening: Pick<OpeningBalance, 'cash' | 'asset' | 'referencePrice'>,
  price: number | null,
): Performance | null {
  if (price === null || opening.referencePrice === null) {
    return null;
  }
  const value = valueAt(price, sum(cash.available, cash.reserved), sum(asset.available, asset.reserved));
  const openingValue = valueAt(opening.referencePrice, BigInt(opening.cash), BigInt(opening.asset));
  if (openingValue === 0n) {
    return null;
  }
  const profit = value - openingValue;
  return { value, openingValue, profit, returnBps: Number((profit * 10_000n) / openingValue) };
}

const sum = (a: number, b: number) => BigInt(a) + BigInt(b);

const valueAt = (price: number, cash: bigint, asset: bigint) => cash + asset * BigInt(price);
