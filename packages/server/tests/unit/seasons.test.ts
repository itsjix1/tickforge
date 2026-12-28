import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { LogCommand } from '../../src/log-format.ts';
import { finishSeason, openingEntries, openSeason, seasonEnd } from '../../src/seasons.ts';
import { ServerState } from '../../src/state.ts';

const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;

describe('seasonEnd', () => {
  it('ends weekly seasons on Mondays at midnight in UTC', () => {
    const wednesday = Date.UTC(2026, 11, 23, 15, 30);
    expect(new Date(seasonEnd(wednesday, WEEK)).toISOString()).toBe('2026-12-28T00:00:00.000Z');
    // Too close to the next Monday for a season of its own.
    const friday = Date.UTC(2026, 11, 25, 15, 30);
    expect(new Date(seasonEnd(friday, WEEK)).toISOString()).toBe('2027-01-04T00:00:00.000Z');
    const monday = Date.UTC(2026, 11, 28);
    expect(new Date(seasonEnd(monday, WEEK)).toISOString()).toBe('2027-01-04T00:00:00.000Z');
    expect(new Date(seasonEnd(monday + 5, WEEK)).toISOString()).toBe('2027-01-04T00:00:00.000Z');
  });

  it('gives every season from half to one and a half of its length', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4_000_000_000_000 }),
        fc.integer({ min: 1, max: 5_256_000 }),
        (startedAt, minutes) => {
          const length = minutes * MINUTE;
          const duration = seasonEnd(startedAt, length) - startedAt;
          expect(duration).toBeGreaterThanOrEqual(length / 2);
          expect(duration).toBeLessThan(1.5 * length);
        },
      ),
    );
  });
});

const BALANCE = { cash: 1_000, asset: 50 };

/** Two people and a bot, a trade and an order that stays open. */
function playSeason(): ServerState {
  const state = new ServerState();
  const order = (accountId: number, side: 'buy' | 'sell', quantity: number): LogCommand => ({
    type: 'placeOrder',
    accountId,
    clientOrderId: `${side}-${quantity}`,
    orderType: 'limit',
    side,
    price: 10,
    quantity,
  });
  const commands: LogCommand[] = [
    { type: 'createAccount', ...BALANCE, tokenHash: 'first' },
    { type: 'createAccount', ...BALANCE, tokenHash: 'second' },
    order(1, 'sell', 5),
    { type: 'createAccount', ...BALANCE, tokenHash: 'third' },
    { type: 'declareBot', accountId: 4 },
    order(2, 'buy', 8),
  ];
  commands.forEach((command, index) => {
    state.apply({ sequence: index + 1, timestamp: 100 + index, command });
  });
  return state;
}

describe('a new season', () => {
  const old = playSeason();
  const finished = finishSeason(old, old.startedAt ?? 0, 5_000);
  const entries = openingEntries(old, finished, { cash: 700, asset: 7 });
  const next = openSeason(finished, entries);

  it('keeps the result of the old one', () => {
    expect(finished).toMatchObject({
      number: 1,
      startedAt: 100,
      endedAt: 5_000,
      lastSequence: 6,
      lastTradeId: 1,
      price: 10,
      bots: [],
    });
    expect(finished.people.map((entry) => entry.name)).toEqual([
      old.profile(1)?.name,
      old.profile(2)?.name,
    ]);
  });

  it('keeps ID, name, token and label of every account and resets the rest', () => {
    for (const [token, accountId, kind] of [
      ['first', 1, 'person'],
      ['second', 2, 'person'],
      ['third', 4, 'bot'],
    ] as const) {
      expect(next.findAccountId(token)).toBe(accountId);
      expect(next.profile(accountId)).toEqual({
        accountId,
        name: old.profile(accountId)?.name,
        kind,
        opening: { cash: 700, asset: 7, price: null, referencePrice: null, timestamp: 5_000 },
      });
      expect(next.exchange.account(accountId)).toEqual({
        accountId,
        cash: { available: 700, reserved: 0 },
        asset: { available: 7, reserved: 0 },
      });
      expect(next.recentFills(accountId)).toEqual([]);
    }
    expect(next.exchange.depth(10)).toEqual({ bids: [], asks: [] });
    expect(next.exchange.recentTrades(10)).toEqual([]);
    expect([next.lastPrice, next.referencePrice]).toEqual([null, null]);
    expect(next.candles['1m'].latest(10)).toEqual([]);
  });

  it('continues the numbers and counts only its own commands', () => {
    expect([next.seasonNumber, next.startedAt, next.commandCount]).toEqual([2, 5_000, 0]);
    expect([next.exchange.lastSequence, next.exchange.lastTradeId]).toEqual([9, 1]);
    expect(old.commandCount).toBe(6);
  });

  it('gives a new account an unused ID and name', () => {
    const state = openSeason(finished, entries);
    state.apply({
      sequence: 10,
      timestamp: 6_000,
      command: { type: 'createAccount', ...BALANCE, tokenHash: 'fourth' },
    });
    expect(state.findAccountId('fourth')).toBe(10);
    const names = [...state.accounts()].map(({ profile }) => profile.name);
    expect(new Set(names).size).toBe(4);
  });

  it('never begins if an account cannot be restored', () => {
    const tooRich = openingEntries(old, finished, { cash: Number.MAX_SAFE_INTEGER, asset: 1 });
    expect(() => openSeason(finished, tooRich)).toThrow('SUPPLY_EXCEEDED');
    const [first] = entries;
    const repeated = first === undefined ? [] : [first, { ...first, sequence: 8 }];
    expect(() => openSeason(finished, repeated)).toThrow('INVALID_COMMAND');
  });
});
