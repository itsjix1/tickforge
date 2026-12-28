import {
  performanceOf,
  type AccountKind,
  type Leaderboard,
  type LeaderboardEntry,
} from '@tickforge/protocol';
import type { ServerState } from './state.ts';

/** Entries in each of the two published lists. */
export const LEADERBOARD_SIZE = 50;

export interface Contender {
  readonly accountId: number;
  readonly name: string;
  readonly returnBps: number;
}

/** Best return first. Equal returns share a rank, and the next one is skipped. */
export function rank(contenders: readonly Contender[]): (Contender & LeaderboardEntry)[] {
  const sorted = [...contenders].sort(
    (a, b) => b.returnBps - a.returnBps || a.accountId - b.accountId,
  );
  let current = 0;
  return sorted.map((contender, index) => {
    if (contender.returnBps !== sorted[index - 1]?.returnBps) {
      current = index + 1;
    }
    return { ...contender, rank: current };
  });
}

/**
 * Ranks people and bots separately. Looking at every account takes time that
 * commands need as well, so a ranking is reused for a moment.
 */
export class Leaderboards {
  readonly #maxAgeMs: number;
  #cached: {
    readonly state: ServerState;
    readonly createdAt: number;
    readonly price: number | null;
    readonly lists: Readonly<Record<AccountKind, readonly (Contender & LeaderboardEntry)[]>>;
  } | null = null;

  constructor(maxAgeMs: number) {
    this.#maxAgeMs = maxAgeMs;
  }

  view(state: ServerState, accountId: number | null): Leaderboard {
    const { price, lists } = this.#current(state);
    const kind = accountId === null ? null : (state.profile(accountId)?.kind ?? null);
    const own =
      kind === null ? undefined : lists[kind].find((entry) => entry.accountId === accountId);
    return {
      price,
      people: lists.person.slice(0, LEADERBOARD_SIZE).map(publicEntry),
      bots: lists.bot.slice(0, LEADERBOARD_SIZE).map(publicEntry),
      you: own === undefined || kind === null ? null : { ...publicEntry(own), kind },
    };
  }

  #current(state: ServerState) {
    const now = performance.now();
    if (
      this.#cached === null ||
      this.#cached.state !== state ||
      now - this.#cached.createdAt >= this.#maxAgeMs
    ) {
      const price = state.referencePrice;
      const contenders: Record<AccountKind, Contender[]> = { person: [], bot: [] };
      for (const { accountId, name, kind, opening } of state.tradedProfiles()) {
        const account = state.exchange.account(accountId);
        const result = account === null ? null : performanceOf(account, opening, price);
        if (result !== null) {
          contenders[kind].push({ accountId, name, returnBps: result.returnBps });
        }
      }
      this.#cached = {
        state,
        createdAt: now,
        price,
        lists: { person: rank(contenders.person), bot: rank(contenders.bot) },
      };
    }
    return this.#cached;
  }
}

/** Lists each field, so that account IDs are not published. */
function publicEntry({ rank, name, returnBps }: LeaderboardEntry): LeaderboardEntry {
  return { rank, name, returnBps };
}
