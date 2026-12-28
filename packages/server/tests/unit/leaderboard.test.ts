import { describe, expect, it } from 'vitest';
import { rank } from '../../src/leaderboard.ts';
import { accountName } from '../../src/names.ts';

describe('rank', () => {
  it('puts the best return first and shares ranks between equal returns', () => {
    const contenders = [-50, 120, 0, 120, 7].map((returnBps, index) => ({
      accountId: index + 1,
      name: `n${index + 1}`,
      returnBps,
    }));
    expect(rank(contenders).map((entry) => [entry.rank, entry.name])).toEqual([
      [1, 'n2'],
      [1, 'n4'],
      [3, 'n5'],
      [4, 'n3'],
      [5, 'n1'],
    ]);
    expect(rank([])).toEqual([]);
  });
});

describe('account names', () => {
  it('are readable, unique and stay the same', () => {
    const names = Array.from({ length: 200_000 }, (_, index) => accountName(index));
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((name) => /^[A-Z][a-z]+ [A-Z][a-z]+ [1-9]\d\d$/.test(name))).toBe(true);
    // A change here would rename every existing account.
    expect(names.slice(0, 3)).toMatchInlineSnapshot(`
      [
        "Autumn Rabbit 276",
        "Able Elk 618",
        "Vivid Magpie 959",
      ]
    `);
  });
});
