import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createLevel, type PriceLevel } from '../../src/price-level.ts';
import { PriceTree } from '../../src/price-tree.ts';

/** Returns the subtree height after checking every AVL balance on the way. */
function checkedHeight(node: PriceLevel | null): number {
  if (node === null) {
    return 0;
  }
  const left = checkedHeight(node.left);
  const right = checkedHeight(node.right);
  expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
  expect(node.height).toBe(1 + Math.max(left, right));
  return node.height;
}

function expectSameContents(tree: PriceTree, model: ReadonlyMap<number, PriceLevel>) {
  const sorted = [...model.values()].sort((a, b) => a.price - b.price);
  const prices = sorted.map((level) => level.price);

  expect(Array.from(tree.levels('ascending'), (level) => level.price)).toEqual(prices);
  expect(tree.lowest()).toBe(sorted.at(0) ?? null);
  expect(tree.highest()).toBe(sorted.at(-1) ?? null);
  expect(Array.from(tree.levels('descending'), (level) => level.price)).toEqual(
    prices.toReversed(),
  );
  checkedHeight(tree.root);
}

describe('price tree', () => {
  it('stays sorted and balanced, and keeps the identity of its levels', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 60 }), { maxLength: 200, size: 'max' }),
        (prices) => {
          const tree = new PriceTree();
          const model = new Map<number, PriceLevel>();
          // Each price toggles: insert when absent, remove when present.
          for (const price of prices) {
            expect(tree.find(price)).toBe(model.get(price) ?? null);
            if (model.delete(price)) {
              tree.remove(price);
            } else {
              const level = createLevel(price);
              model.set(price, level);
              tree.insert(level);
            }
            expectSameContents(tree, model);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('stays balanced for sorted input and ignores unknown prices', () => {
    const tree = new PriceTree();
    for (let price = 1; price <= 1_023; price += 1) {
      tree.insert(createLevel(price));
    }
    expect(checkedHeight(tree.root)).toBe(10);

    tree.remove(5_000);
    expect(Array.from(tree.levels('ascending'))).toHaveLength(1_023);
  });
});
