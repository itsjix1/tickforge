import type { PriceLevel } from './price-level.ts';

type Node = PriceLevel | null;

/**
 * AVL tree of price levels keyed by price. Lookup, insertion, removal and
 * finding either end are O(log n) in the worst case.
 */
export class PriceTree {
  #root: Node = null;

  get root(): Node {
    return this.#root;
  }

  find(price: number): Node {
    let node = this.#root;
    while (node !== null && node.price !== price) {
      node = price < node.price ? node.left : node.right;
    }
    return node;
  }

  /** The price must not be in the tree already. */
  insert(level: PriceLevel): void {
    this.#root = insert(this.#root, level);
  }

  /** Does nothing if the price is not in the tree. */
  remove(price: number): void {
    this.#root = remove(this.#root, price);
  }

  lowest(): Node {
    return this.#root === null ? null : leftmost(this.#root);
  }

  highest(): Node {
    let node = this.#root;
    while (node?.right != null) {
      node = node.right;
    }
    return node;
  }

  /** Visits levels in price order. The tree must not change meanwhile. */
  *levels(order: 'ascending' | 'descending'): Generator<PriceLevel, void> {
    const ascending = order === 'ascending';
    const pending: PriceLevel[] = [];
    let node = this.#root;
    for (;;) {
      while (node !== null) {
        pending.push(node);
        node = ascending ? node.left : node.right;
      }
      const next = pending.pop();
      if (next === undefined) {
        return;
      }
      yield next;
      node = ascending ? next.right : next.left;
    }
  }
}

function insert(node: Node, level: PriceLevel): PriceLevel {
  if (node === null) {
    return level;
  }
  if (level.price < node.price) {
    node.left = insert(node.left, level);
  } else {
    node.right = insert(node.right, level);
  }
  return rebalance(node);
}

function remove(node: Node, price: number): Node {
  if (node === null) {
    return null;
  }
  if (price < node.price) {
    node.left = remove(node.left, price);
  } else if (price > node.price) {
    node.right = remove(node.right, price);
  } else if (node.left === null) {
    return node.right;
  } else if (node.right === null) {
    return node.left;
  } else {
    // Relink the successor instead of copying its contents, because open
    // orders hold references to their level.
    const successor = leftmost(node.right);
    successor.right = removeLeftmost(node.right);
    successor.left = node.left;
    return rebalance(successor);
  }
  return rebalance(node);
}

function removeLeftmost(node: PriceLevel): Node {
  if (node.left === null) {
    return node.right;
  }
  node.left = removeLeftmost(node.left);
  return rebalance(node);
}

function leftmost(node: PriceLevel): PriceLevel {
  let current = node;
  while (current.left !== null) {
    current = current.left;
  }
  return current;
}

function rebalance(node: PriceLevel): PriceLevel {
  const { left, right } = node;
  const balance = heightOf(left) - heightOf(right);
  if (left !== null && balance > 1) {
    if (heightOf(left.left) < heightOf(left.right)) {
      node.left = rotateLeft(left);
    }
    return rotateRight(node);
  }
  if (right !== null && balance < -1) {
    if (heightOf(right.right) < heightOf(right.left)) {
      node.right = rotateRight(right);
    }
    return rotateLeft(node);
  }
  updateHeight(node);
  return node;
}

function rotateLeft(node: PriceLevel): PriceLevel {
  const pivot = node.right;
  if (pivot === null) {
    return node;
  }
  node.right = pivot.left;
  pivot.left = node;
  updateHeight(node);
  updateHeight(pivot);
  return pivot;
}

function rotateRight(node: PriceLevel): PriceLevel {
  const pivot = node.left;
  if (pivot === null) {
    return node;
  }
  node.left = pivot.right;
  pivot.right = node;
  updateHeight(node);
  updateHeight(pivot);
  return pivot;
}

function heightOf(node: Node): number {
  return node === null ? 0 : node.height;
}

function updateHeight(node: PriceLevel): void {
  node.height = 1 + Math.max(heightOf(node.left), heightOf(node.right));
}
