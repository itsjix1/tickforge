# Tickforge

A simulated exchange. Fake money only.

This phase contains the matching engine: a deterministic, single-symbol limit
order book in pure TypeScript with no runtime dependencies. There is no server,
database or UI yet.

## Getting started

Requires Node.js 22.18 or later.

```sh
npm install
npm run check   # lint, type-check and tests
npm run bench   # throughput and latency
npm run build   # compile to packages/engine/dist
```

## Usage

```ts
import { MatchingEngine, replay } from '@tickforge/engine';

const engine = new MatchingEngine();
engine.submit({ type: 'limit', orderId: 1, side: 'sell', price: 100, quantity: 5 });
engine.submit({ type: 'market', orderId: 2, side: 'buy', quantity: 2 });
// accepted (sequence 3), trade 2 @ 100 (sequence 4)

engine.submit({ type: 'cancel', orderId: 1 });
engine.depth(10); // aggregated levels, best price first
engine.snapshot(); // complete state

const { events, engine: rebuilt } = replay(commandLog);
```

## Behaviour

- **Priority:** best price first, then oldest order. A partially filled order
  keeps its place. Trades execute at the resting order's price.
- **Limit** orders rest until filled or cancelled. **IOC** and **market** orders
  never rest; any remainder is cancelled with reason `unfilled`.
- **Prices and quantities** are integers from 1 to `MAX_PRICE` (1,000,000,000
  ticks) and `MAX_QUANTITY` (500,000,000).
- **Order IDs** are positive integers assigned by the caller, and each accepted
  order must have a higher ID than the last. This rules out reuse without
  storing every past ID.
- **Events** are `accepted`, `trade`, `rested`, `cancelled` and `rejected`,
  numbered consecutively from 1. Every command yields at least one.
- **Invalid commands** do not throw. They yield one `rejected` event with a typed
  error code and leave the book unchanged.
- **Determinism:** the engine reads no clock, uses no randomness and performs no
  I/O, so replaying a command log reproduces the same events and state.

## Complexity

L is the number of price levels on one side of the book.

| Operation         | Cost                                                  |
| ----------------- | ----------------------------------------------------- |
| Add               | O(log L)                                              |
| Match             | O(1) per maker, plus O(log L) per level emptied       |
| Cancel by ID      | O(1), plus O(log L) if it empties the level           |
| Best bid or ask   | O(1)                                                  |
| Depth of N levels | O(N + log L)                                          |
| Snapshot          | O(open orders)                                        |

Each side is an AVL tree of price levels, each level is a doubly linked FIFO
queue, and a hash map finds open orders by ID. Hash map costs are averages; the
rest are worst case.

## Testing

Unit tests cover each order type and its edge cases. Property-based tests check
that the book is never crossed, quantity is conserved, fills follow price-time
priority and replay is deterministic. The engine is also compared after every
command with a naive reference matcher on random command sequences.

## Benchmark

Measured on an Intel Core i5-1145G7 laptop on battery power, Windows 11, Node.js
26.14. Throughput is the median of seven runs of 500,000 commands.

| Scenario                                       | Commands/s | Orders/s |    p50 |    p99 |
| ---------------------------------------------- | ---------: | -------: | -----: | -----: |
| Mixed flow, about 200 price levels             |  1,527,227 |  917,198 | 0.6 µs | 2.2 µs |
| Limit and cancel, tens of thousands of levels  |    300,047 |  149,998 | 3.5 µs | 7.7 µs |

Orders/s excludes cancels. Latency is per command and includes about 0.2 µs of
timer cost at 0.1 µs resolution. Results depend heavily on CPU power state.

## Limitations

- One symbol per engine instance, and no accounts, balances or self-trade
  prevention.
- No amend, stop, post-only, fill-or-kill or iceberg orders.
- State lives in memory. Recovery means replaying the full log; loading a
  snapshot is not supported.
- A JavaScript `Map` holds about 16.7 million entries, which caps open orders.
- The benchmark is single-threaded and in-process, with no network or storage.
