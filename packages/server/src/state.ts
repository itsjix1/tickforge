import { Exchange, type Outcome } from '@tickforge/exchange';
import type { LogEntry } from './log-format.ts';

/** Everything the server derives from the log: the exchange and its API tokens. */
export class ServerState {
  readonly exchange = new Exchange();
  readonly #accountsByTokenHash = new Map<string, number>();

  apply(entry: LogEntry): Outcome {
    const outcome = this.exchange.apply(entry);
    if (entry.command.type === 'createAccount' && outcome.type === 'accountCreated') {
      this.#accountsByTokenHash.set(entry.command.tokenHash, outcome.account.accountId);
    }
    return outcome;
  }

  findAccountId(tokenHash: string): number | null {
    return this.#accountsByTokenHash.get(tokenHash) ?? null;
  }
}
