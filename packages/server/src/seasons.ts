import type { FinishedSeason } from '@tickforge/protocol';
import { finalLeaderboard } from './leaderboard.ts';
import type { LogEntry } from './log-format.ts';
import { ServerState } from './state.ts';

const DAY_MS = 86_400_000;
/** The first Monday of Unix time. Weekly seasons end on Mondays, at 00:00 UTC. */
const FIRST_MONDAY = 4 * DAY_MS;

export interface SeasonOptions {
  /** Zero means that seasons do not end by time. */
  readonly seasonLengthMs: number;
  /** Zero means that seasons do not end by the size of their log. */
  readonly seasonMaxCommands: number;
}

/** A finished season together with the point at which the next one continues. */
export interface SeasonRecord extends FinishedSeason {
  /** Everything up to here belongs to this season or an earlier one. */
  readonly lastSequence: number;
  readonly lastTradeId: number;
}

/**
 * When a season that began at `startedAt` ends. The ends are at multiples of the
 * length, so they neither drift nor depend on when the server was running. A
 * season that would have less than half of its length gets the next end instead.
 */
export function seasonEnd(startedAt: number, lengthMs: number): number {
  const earliest = startedAt + lengthMs / 2;
  return FIRST_MONDAY + Math.ceil((earliest - FIRST_MONDAY) / lengthMs) * lengthMs;
}

/** Summary of a season, of which nothing else is kept. */
export function finishSeason(state: ServerState, startedAt: number, endedAt: number): SeasonRecord {
  const { lastSequence, lastTradeId } = state.exchange;
  return {
    number: state.seasonNumber,
    startedAt,
    endedAt,
    ...finalLeaderboard(state),
    lastSequence,
    lastTradeId,
  };
}

/**
 * First entries of the season after `finished`: every account again, with the same
 * ID, token, name and label, but with a new opening balance.
 *
 * IDs are never used twice, not even in different seasons. A late request that
 * names an order of the old season therefore cannot meet a new one.
 */
export function openingEntries(
  state: ServerState,
  finished: SeasonRecord,
  balance: { readonly cash: number; readonly asset: number },
): LogEntry[] {
  return Array.from(state.accounts(), ({ profile, tokenHash }, index) => ({
    sequence: finished.lastSequence + index + 1,
    timestamp: finished.endedAt,
    command: {
      type: 'restoreAccount',
      accountId: profile.accountId,
      ...balance,
      tokenHash,
      isBot: profile.kind === 'bot',
    },
  }));
}

/**
 * State at the beginning of the season after `finished`.
 *
 * @throws if an account cannot be restored, for example because the opening
 * balances of all accounts together would be too large.
 */
export function openSeason(finished: SeasonRecord, entries: readonly LogEntry[]): ServerState {
  const state = new ServerState(finished);
  for (const entry of entries) {
    const outcome = state.apply(entry);
    if (outcome.type !== 'accountCreated') {
      throw new Error(`An account cannot be restored: ${JSON.stringify(outcome)}`);
    }
  }
  return state;
}
