import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { decodeCommand, LOG_VERSION } from '../../src/log-format.ts';
import { ServerState } from '../../src/state.ts';

/**
 * A log of version 1 together with the state that the server of that time made
 * of it. The file was written by that server and must never be generated again.
 */
const golden = JSON.parse(
  readFileSync(new URL('../fixtures/log-version-1.json', import.meta.url), 'utf8'),
) as {
  rows: [timestamp: number, payload: { accountId?: number }][];
  outcomes: {
    executions?: { makerOrderId: number }[];
  }[];
  expected: { profiles: { accountId: number; opening: object }[] };
};

/** Everything the state holds, as it would look in JSON. */
function describeState(state: ServerState): unknown {
  const exchange = state.exchange.snapshot();
  const accounts = exchange.accounts.map(({ accountId }) => accountId);
  return JSON.parse(
    JSON.stringify({
      exchange,
      lastPrice: state.lastPrice,
      profiles: accounts.map((accountId) => state.profile(accountId)),
      fills: accounts.map((accountId) => state.recentFills(accountId)),
      candles: {
        '1m': state.candles['1m'].latest(1_000),
        '5m': state.candles['5m'].latest(1_000),
        '15m': state.candles['15m'].latest(1_000),
      },
    }),
  );
}

/** The reference price is derived from the log, but was not yet at that time. */
function withReferencePrices(state: ServerState, expected: (typeof golden)['expected']) {
  return {
    ...expected,
    profiles: expected.profiles.map((profile) => ({
      ...profile,
      opening: {
        ...profile.opening,
        referencePrice: state.profile(profile.accountId)?.opening.referencePrice,
      },
    })),
  };
}

it('replays a log of version 1 to exactly the state of its time', () => {
  const state = new ServerState();
  let selfTrades = 0;
  golden.rows.forEach(([timestamp, payload], index) => {
    const outcome = state.apply({
      sequence: index + 1,
      timestamp,
      command: decodeCommand(1, payload),
    });
    expect(JSON.parse(JSON.stringify(outcome)), `command ${index + 1}`).toEqual(
      golden.outcomes[index],
    );
    for (const { makerOrderId } of golden.outcomes[index]?.executions ?? []) {
      if (golden.rows[makerOrderId - 1]?.[1].accountId === payload.accountId) {
        selfTrades += 1;
      }
    }
  });
  expect(describeState(state)).toEqual(withReferencePrices(state, golden.expected));
  // Otherwise the log would not show that such trades are still replayed.
  expect(selfTrades).toBe(42);
});

it('prevents the same self-trades in a log of the current version', () => {
  const state = new ServerState();
  let prevented = 0;
  golden.rows.forEach(([timestamp, payload], index) => {
    const outcome = state.apply({
      sequence: index + 1,
      timestamp,
      command: decodeCommand(LOG_VERSION, payload),
    });
    if (outcome.type === 'orderPlaced') {
      prevented += Number(outcome.placement.cancelReason === 'selfTrade');
      for (const { makerOrderId } of outcome.executions) {
        expect(golden.rows[makerOrderId - 1]?.[1].accountId).not.toBe(payload.accountId);
      }
    }
  });
  expect(prevented).toBeGreaterThan(10);
});
