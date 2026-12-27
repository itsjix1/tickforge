import { Exchange, type Outcome } from '@tickforge/exchange';
import { SNAPSHOT_FILLS, type AccountFill, type CandleInterval } from '@tickforge/protocol';
import { CandleSeries } from './candles.ts';
import type { LogEntry } from './log-format.ts';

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

  apply(entry: LogEntry): Outcome {
    const outcome = this.exchange.apply(entry);
    if (entry.command.type === 'createAccount' && outcome.type === 'accountCreated') {
      this.#accountsByTokenHash.set(entry.command.tokenHash, outcome.account.accountId);
    } else if (outcome.type === 'orderPlaced') {
      for (const { accountId, fill } of this.fillsOf(outcome)) {
        this.#remember(accountId, fill);
      }
      for (const { trade } of outcome.executions) {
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
