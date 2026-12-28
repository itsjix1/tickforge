import { Exchange, type ExchangeOrigin, type Outcome } from '@tickforge/exchange';
import {
  SNAPSHOT_FILLS,
  type AccountFill,
  type AccountKind,
  type AccountProfile,
  type CandleInterval,
} from '@tickforge/protocol';
import { CandleSeries } from './candles.ts';
import type {
  CreateAccountLogCommand,
  LogEntry,
  RestoreAccountLogCommand,
} from './log-format.ts';
import { accountName } from './names.ts';
import { ReferencePrice } from './reference-price.ts';

/** Outcomes of the exchange, and of commands that do not concern it. */
export type ServerOutcome = Outcome | { readonly type: 'botDeclared' };

/** The end of the season before, after which everything starts again. */
export interface SeasonOrigin extends ExchangeOrigin {
  readonly number: number;
  readonly endedAt: number;
}

/**
 * Everything the server derives from the log of one season. Replaying it gives
 * equal state.
 */
export class ServerState {
  readonly seasonNumber: number;
  /** Sequence of the last entry before this season. */
  readonly originSequence: number;
  readonly exchange: Exchange;
  readonly candles: Readonly<Record<CandleInterval, CandleSeries>> = {
    '1m': new CandleSeries('1m'),
    '5m': new CandleSeries('5m'),
    '15m': new CandleSeries('15m'),
  };
  readonly #accountsByTokenHash = new Map<string, number>();
  readonly #fillsByAccount = new Map<number, AccountFill[]>();
  readonly #profiles = new Map<number, AccountProfile>();
  readonly #referencePrice = new ReferencePrice();
  #lastPrice: number | null = null;
  #startedAt: number | null;
  #commandCount = 0;
  #lastEntry: LogEntry | null = null;

  /** Without an earlier season, the first command is the beginning. */
  constructor(previous: SeasonOrigin | null = null) {
    this.seasonNumber = previous === null ? 1 : previous.number + 1;
    this.originSequence = previous?.lastSequence ?? 0;
    this.exchange = new Exchange(undefined, previous ?? undefined);
    this.#startedAt = previous?.endedAt ?? null;
  }

  /** `null` as long as the first season has no command. */
  get startedAt(): number | null {
    return this.#startedAt;
  }

  /** Commands of this season, without the accounts carried over from the last. */
  get commandCount(): number {
    return this.#commandCount;
  }

  /** The newest entry of this season that is part of the state. */
  get lastEntry(): LogEntry | null {
    return this.#lastEntry;
  }

  apply(entry: LogEntry): ServerOutcome {
    const outcome = this.#apply(entry);
    this.#lastEntry = entry;
    return outcome;
  }

  #apply(entry: LogEntry): ServerOutcome {
    const { sequence, timestamp, command } = entry;
    this.#startedAt ??= timestamp;
    if (command.type === 'restoreAccount') {
      return this.#openAccount(entry, command, command.isBot ? 'bot' : 'person');
    }
    this.#commandCount += 1;
    if (command.type === 'createAccount') {
      return this.#openAccount(entry, command, 'person');
    }
    if (command.type === 'declareBot') {
      this.exchange.skip(sequence);
      const profile = this.#profiles.get(command.accountId);
      if (profile !== undefined) {
        this.#profiles.set(command.accountId, { ...profile, kind: 'bot' });
      }
      return { type: 'botDeclared' };
    }
    const outcome = this.exchange.apply({ sequence, timestamp, command });
    if (outcome.type === 'orderPlaced') {
      for (const { accountId, fill } of this.fillsOf(outcome)) {
        this.#remember(accountId, fill);
      }
      for (const { trade } of outcome.executions) {
        if (this.#lastPrice === null) {
          this.#setFirstPrice(trade.price);
        }
        this.#lastPrice = trade.price;
        this.#referencePrice.add(trade.price, trade.quantity);
        this.candles['1m'].add(trade);
        this.candles['5m'].add(trade);
        this.candles['15m'].add(trade);
      }
    }
    return outcome;
  }

  findAccountId(tokenHash: string): number | null {
    return this.#accountsByTokenHash.get(tokenHash) ?? null;
  }

  /** All accounts in the order in which they were opened, which their names follow. */
  *accounts(): Generator<{ readonly profile: AccountProfile; readonly tokenHash: string }> {
    for (const [tokenHash, accountId] of this.#accountsByTokenHash) {
      const profile = this.#profiles.get(accountId);
      if (profile !== undefined) {
        yield { profile, tokenHash };
      }
    }
  }

  /** Price of the last trade. */
  get lastPrice(): number | null {
    return this.#lastPrice;
  }

  /** Price for valuations, which a single small trade cannot set. */
  get referencePrice(): number | null {
    return this.#referencePrice.price;
  }

  profile(accountId: number): AccountProfile | null {
    return this.#profiles.get(accountId) ?? null;
  }

  /** Profiles of all accounts that have traded at least once. */
  *tradedProfiles(): Generator<AccountProfile> {
    for (const accountId of this.#fillsByAccount.keys()) {
      const profile = this.#profiles.get(accountId);
      if (profile !== undefined) {
        yield profile;
      }
    }
  }

  /** An account's latest fills, oldest first, up to `SNAPSHOT_FILLS`. */
  recentFills(accountId: number): AccountFill[] {
    return this.#fillsByAccount.get(accountId)?.slice(-SNAPSHOT_FILLS) ?? [];
  }

  /** Both sides of every trade that an order caused on entry. */
  *fillsOf({
    placement,
    executions,
  }: Extract<Outcome, { type: 'orderPlaced' }>): Generator<{
    accountId: number;
    fill: AccountFill;
  }> {
    for (const { trade, makerOrderId } of executions) {
      const { tradeId, price, quantity, timestamp } = trade;
      for (const [orderId, role] of [
        [makerOrderId, 'maker'],
        [placement.orderId, 'taker'],
      ] as const) {
        const order = this.exchange.order(orderId);
        if (order !== null) {
          const { accountId, side } = order;
          yield { accountId, fill: { tradeId, orderId, side, price, quantity, role, timestamp } };
        }
      }
    }
  }

  #openAccount(
    { sequence, timestamp }: LogEntry,
    command: CreateAccountLogCommand | RestoreAccountLogCommand,
    kind: AccountKind,
  ): Outcome {
    const { cash, asset, tokenHash } = command;
    const outcome = this.exchange.apply({
      sequence,
      timestamp,
      command: {
        type: 'createAccount',
        cash,
        asset,
        ...(command.type === 'restoreAccount' && { accountId: command.accountId }),
      },
    });
    if (outcome.type === 'accountCreated') {
      const { accountId } = outcome.account;
      const name = accountName(this.#profiles.size);
      const { lastPrice: price, referencePrice } = this;
      this.#accountsByTokenHash.set(tokenHash, accountId);
      this.#profiles.set(accountId, {
        accountId,
        name,
        kind,
        opening: { cash, asset, price, referencePrice, timestamp },
      });
    }
    return outcome;
  }

  /** Happens once. Accounts opened before had no price to start from. */
  #setFirstPrice(price: number): void {
    for (const [accountId, profile] of this.#profiles) {
      this.#profiles.set(accountId, {
        ...profile,
        opening: { ...profile.opening, price, referencePrice: price },
      });
    }
  }

  #remember(accountId: number, fill: AccountFill): void {
    const fills = this.#fillsByAccount.get(accountId);
    if (fills === undefined) {
      this.#fillsByAccount.set(accountId, [fill]);
      return;
    }
    fills.push(fill);
    if (fills.length >= 2 * SNAPSHOT_FILLS) {
      fills.splice(0, fills.length - SNAPSHOT_FILLS);
    }
  }
}
