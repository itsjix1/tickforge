import { Exchange, type Outcome } from '@tickforge/exchange';
import {
  SNAPSHOT_FILLS,
  type AccountFill,
  type AccountProfile,
  type CandleInterval,
} from '@tickforge/protocol';
import { CandleSeries } from './candles.ts';
import type { LogEntry } from './log-format.ts';
import { accountName } from './names.ts';
import { ReferencePrice } from './reference-price.ts';

/** Outcomes of the exchange, and of commands that do not concern it. */
export type ServerOutcome = Outcome | { readonly type: 'botDeclared' };

/** Everything the server derives from the log. Replaying it gives equal state. */
export class ServerState {
  readonly exchange = new Exchange();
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

  apply(entry: LogEntry): ServerOutcome {
    const { sequence, timestamp, command } = entry;
    if (command.type === 'declareBot') {
      this.exchange.skip(sequence);
      const profile = this.#profiles.get(command.accountId);
      if (profile !== undefined) {
        this.#profiles.set(command.accountId, { ...profile, kind: 'bot' });
      }
      return { type: 'botDeclared' };
    }
    const outcome = this.exchange.apply({ sequence, timestamp, command });
    if (command.type === 'createAccount' && outcome.type === 'accountCreated') {
      const { accountId } = outcome.account;
      this.#accountsByTokenHash.set(command.tokenHash, accountId);
      this.#profiles.set(accountId, {
        accountId,
        name: accountName(this.#profiles.size),
        kind: 'person',
        opening: {
          cash: command.cash,
          asset: command.asset,
          price: this.#lastPrice,
          referencePrice: this.referencePrice,
          timestamp,
        },
      });
    } else if (outcome.type === 'orderPlaced') {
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
