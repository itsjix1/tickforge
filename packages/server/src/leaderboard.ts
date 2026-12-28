import {
  performanceOf,
  type AccountKind,
  type FinalLeaderboard,
  type Leaderboard,
  type LeaderboardEntry,
  type Season,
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

interface Ranking {
  readonly price: number | null;
  readonly lists: Readonly<Record<AccountKind, readonly (Contender & LeaderboardEntry)[]>>;
}

/** Ranks all accounts that have traded, people and bots separately. */
function rankAccounts(state: ServerState): Ranking {
  const price = state.referencePrice;
  const contenders: Record<AccountKind, Contender[]> = { person: [], bot: [] };
  for (const { accountId, name, kind, opening } of state.tradedProfiles()) {
    const account = state.exchange.account(accountId);
    const result = account === null ? null : performanceOf(account, opening, price);
    if (result !== null) {
      contenders[kind].push({ accountId, name, returnBps: result.returnBps });
    }
  }
  return { price, lists: { person: rank(contenders.person), bot: rank(contenders.bot) } };
}

const publicLists = ({ price, lists }: Ranking): FinalLeaderboard => ({
  price,
  people: lists.person.slice(0, LEADERBOARD_SIZE).map(publicEntry),
  bots: lists.bot.slice(0, LEADERBOARD_SIZE).map(publicEntry),
});

/** What remains of a season. */
export const finalLeaderboard = (state: ServerState): FinalLeaderboard =>
  publicLists(rankAccounts(state));

/**
 * The current ranking. Looking at every account takes time that commands need as
 * well, so a ranking is reused for a moment.
 */
export class Leaderboards {
  readonly #maxAgeMs: number;
  #cached: {
    readonly state: ServerState;
    readonly createdAt: number;
    readonly ranking: Ranking;
  } | null = null;

  constructor(maxAgeMs: number) {
    this.#maxAgeMs = maxAgeMs;
  }

  view(state: ServerState, season: Season, accountId: number | null): Leaderboard {
    const ranking = this.#current(state);
    const kind = accountId === null ? null : (state.profile(accountId)?.kind ?? null);
    const own =
      kind === null ? undefined : ranking.lists[kind].find((entry) => entry.accountId === accountId);
    return {
      season,
      ...publicLists(ranking),
      you: own === undefined || kind === null ? null : { ...publicEntry(own), kind },
    };
  }

  #current(state: ServerState): Ranking {
    const now = performance.now();
    if (
      this.#cached === null ||
      this.#cached.state !== state ||
      now - this.#cached.createdAt >= this.#maxAgeMs
    ) {
      this.#cached = { state, createdAt: now, ranking: rankAccounts(state) };
    }
    return this.#cached.ranking;
  }
}

/** Lists each field, so that account IDs are not published. */
function publicEntry({ rank, name, returnBps }: LeaderboardEntry): LeaderboardEntry {
  return { rank, name, returnBps };
}
