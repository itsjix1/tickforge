# Tickforge

A simulated exchange for one cash/asset pair. Fake money only.

Tickforge consists of a deterministic matching engine, an exchange core that adds
accounts and settlement, and an HTTP server that makes both durable with
PostgreSQL. There is no WebSocket feed or user interface yet.

| Package                                  | Purpose                                                       |
| ---------------------------------------- | ------------------------------------------------------------- |
| [`@tickforge/engine`](packages/engine)     | Limit order book with price-time priority. Pure, no dependencies. |
| [`@tickforge/exchange`](packages/exchange) | Accounts, reservations and settlement. Pure, uses the engine. |
| [`@tickforge/server`](packages/server)     | HTTP API, command sequencing, command log and recovery.       |

## Getting started

Requires Node.js 22.18 or later. Nothing else needs to be installed: development
and tests use a real PostgreSQL 18 from the `embedded-postgres` package. It
listens on a free loopback port and keeps its files in the gitignored `.data`
directory.

```sh
npm install
npm run dev            # local PostgreSQL and the API on http://127.0.0.1:3000
npm run check          # lint, type-check and all tests
npm run bench          # matching engine benchmark
npm run bench:server   # end-to-end HTTP benchmark, about 90 seconds
```

To run against any other PostgreSQL, for example a hosted one:

```sh
npm run build
DATABASE_URL=postgresql://user:password@host/database npm start
```

In PowerShell, set the variable first: `$env:DATABASE_URL = 'postgresql://...'`.

The server creates its tables on first start. It needs a direct connection: a
pooler in transaction mode does not support the session lock described below.

### Configuration

| Variable              |     Default | Meaning                                                  |
| --------------------- | ----------: | -------------------------------------------------------- |
| `DATABASE_URL`        |    required | PostgreSQL connection URL                                |
| `HOST`                | `127.0.0.1` | Address to listen on                                     |
| `PORT`                |      `3000` | Port to listen on; `0` picks a free one                  |
| `LOG_LEVEL`           |      `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` |
| `MAX_QUEUE`           |      `5000` | Commands in progress before new ones get a 503           |
| `DATABASE_TIMEOUT_MS` |     `10000` | Time after which a commit counts as unknown              |
| `LOCK_TIMEOUT_MS`     |     `10000` | Time to wait for another instance to stop                |
| `DEMO_CASH`           |   `1000000` | Opening cash of a demo account                           |
| `DEMO_ASSET`          |     `10000` | Opening asset balance of a demo account                  |

## API

Bodies and responses are JSON. Endpoints marked with a key need the header
`Authorization: Bearer <token>`.

| Endpoint                    |     | Purpose                                                       |
| --------------------------- | --- | ------------------------------------------------------------- |
| `POST /v1/accounts`         |     | Open a demo account. The token is returned only here.         |
| `GET /v1/account`           | 🔑  | Own balances, split into available and reserved               |
| `POST /v1/orders`           | 🔑  | Place a `limit`, `ioc` or `market` order                      |
| `DELETE /v1/orders/:id`     | 🔑  | Cancel an own open order                                      |
| `GET /v1/orders`            | 🔑  | Own open orders, oldest first (`limit` to 1000, `after` an ID) |
| `GET /v1/book`              |     | Aggregated depth (`levels` to 100)                            |
| `GET /v1/trades`            |     | Recent trades, newest first (`limit` to 1000)                 |
| `GET /health`               |     | 200 when commands are accepted, otherwise 503                 |

```sh
curl -X POST http://127.0.0.1:3000/v1/accounts
# {"accountId":1,"cash":{"available":1000000,"reserved":0},"asset":{...},"token":"tf_..."}

curl -X POST http://127.0.0.1:3000/v1/orders \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"clientOrderId":"my-1","type":"limit","side":"buy","price":100,"quantity":5}'
# {"orderId":2,"clientOrderId":"my-1",...,"status":"open","filledQuantity":0,"fills":[]}
```

### Retrying safely

Every order carries a `clientOrderId` that is unique within the account. Sending
the same order again returns the original result with the header
`Idempotent-Replay: true`, also after a restart and also if the order was
refused. The result describes the moment of entry, not later fills. Using the ID
for a different order is a conflict.

Cancelling twice is harmless: the second attempt reports `ORDER_NOT_OPEN`.
Opening an account is not idempotent. If that response is lost, open another one.

### Errors

Every error has the form `{"error":{"code":"...","message":"..."}}`.

| Status | Codes                                                                                 |
| -----: | ------------------------------------------------------------------------------------- |
|    400 | `VALIDATION_ERROR`, `BAD_REQUEST`                                                     |
|    401 | `UNAUTHORIZED`                                                                        |
|    404 | `NOT_FOUND`, `ORDER_NOT_FOUND` (also for orders of other accounts)                    |
|    409 | `CLIENT_ORDER_ID_CONFLICT`, `ORDER_NOT_OPEN`                                          |
|    413 | `PAYLOAD_TOO_LARGE`                                                                   |
|    415 | `UNSUPPORTED_MEDIA_TYPE`                                                              |
|    422 | `INSUFFICIENT_CASH`, `INSUFFICIENT_ASSET`, `NOTIONAL_TOO_LARGE`, `SUPPLY_EXCEEDED`, `CAPACITY_REACHED` |
|    500 | `INTERNAL_ERROR`                                                                      |
|    503 | `QUEUE_FULL`, `UNAVAILABLE` (not executed), `OUTCOME_UNKNOWN` (retry to find out)     |

## Exchange rules

- **Integers only.** Prices go up to 1,000,000,000 and quantities up to
  500,000,000. Their product and the total supply of cash and assets must be safe
  integers (at most 2^53 - 1), so no balance can ever lose precision.
- **Reservations.** A limit or IOC buy reserves price times quantity and a sell
  reserves its quantity. Trades settle from the reservation. Cancels, unfilled IOC
  remainders and price improvement return to the available balance at once.
- **Market buys** are priced against the current book. If the exact cost exceeds
  the available cash, the whole order is rejected.
- **Self-trades are allowed.** An account can trade with its own resting orders. It
  pays itself, so its totals do not change, but the trade is public and counts as
  volume. The cash must still be available up front.
- **Ownership.** Only the owner can cancel an order. To anyone else it looks as if
  the order did not exist.

## Durability

The only stored state is `command_log`, an append-only table with one versioned
row per command. Balances, orders, results and token hashes are rebuilt from it.

1. **One order.** A sequencer takes waiting commands in batches and numbers them.
   A command's sequence number is also the ID of the order or account it creates.
2. **Commit first.** The batch is written in one transaction. Only after
   PostgreSQL has confirmed the commit are the commands applied and answered.
   Commands that arrive in the meantime form the next batch.
3. **Never guess.** If a commit fails, times out or loses its connection, waiting
   clients get a 503, the state in memory is discarded and the log is replayed.
4. **One writer.** The connection that writes also holds a PostgreSQL advisory
   lock. Without the lock there is no connection to write with. Once a new
   connection has the lock, the old session has ended, so an uncertain commit is
   either visible in the log or will never be.
5. **Startup.** The server listens only after the whole log has been replayed. It
   refuses to start on a gap, an unknown version or a malformed row.
6. **Shutdown.** On Ctrl+C or `SIGTERM` the server refuses new commands, completes
   the accepted ones, answers them and releases the lock.

API tokens are 256 random bits. Only their SHA-256 hash is stored, and neither
tokens nor headers or query strings are logged.

## Matching engine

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

- **Priority:** best price first, then oldest order. A partially filled order
  keeps its place. Trades execute at the resting order's price.
- **Limit** orders rest until filled or cancelled. **IOC** and **market** orders
  never rest; any remainder is cancelled with reason `unfilled`.
- **Order IDs** are positive integers assigned by the caller, and each accepted
  order must have a higher ID than the last. This rules out reuse without
  storing every past ID.
- **Events** are `accepted`, `trade`, `rested`, `cancelled` and `rejected`,
  numbered consecutively from 1. Every command yields at least one.
- **Invalid commands** do not throw. They yield one `rejected` event with a typed
  error code and leave the book unchanged.
- **Determinism:** the engine reads no clock, uses no randomness and performs no
  I/O, so replaying a command log reproduces the same events and state.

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

- **Engine:** unit tests, property-based invariants and a comparison with a naive
  reference matcher on random command sequences.
- **Exchange:** property-based tests check after every command that cash and
  assets are conserved, no balance is negative and reservations equal the open
  orders, both with small numbers and near the limits. Balances and open orders
  are compared with a naive reference model, and replay must give identical state.
- **API:** integration tests against real PostgreSQL.
- **Failures:** a proxy between server and database withholds, drops or cuts
  traffic at exact points, for example after a commit but before its confirmation.
- **Crashes:** the server runs as a child process, is killed eight times at random
  moments under concurrent load and restarted. Every acknowledged result must
  match a clean replay of the log, and retrying every order must create no
  duplicate.

## Benchmarks

### Server

`npm run bench:server` measures complete HTTP round trips. The load generator,
the server and PostgreSQL 18.7 share one laptop: Intel Core i5-1145G7, 8 GB of
memory, NVMe SSD, Windows 11, Node.js 26.14. Each connection sends its next
command after the previous answer. The mix is about 20% cancels, 60% limit, 12%
IOC and 8% market orders from 100 accounts, after 5,000 commands of warm-up.
`fsync` and `synchronous_commit` are on.

The results depend mostly on the CPU, which this laptop slows down on battery.
Each row is a single run: 95,000 measured commands with 64 connections, 40,000
with 256, 20,000 with 16 and 3,000 to 4,000 with one.

| Power   | WAL sync method | Connections | Commands/s |     p50 |      p99 |
| ------- | --------------- | ----------: | ---------: | ------: | -------: |
| Mains   | `open_datasync` |           1 |      1,769 |  0.4 ms |   1.5 ms |
| Mains   | `open_datasync` |          16 |     10,687 |  1.3 ms |   4.7 ms |
| Mains   | `open_datasync` |          64 |     14,133 |  3.9 ms |  12.4 ms |
| Mains   | `open_datasync` |         256 |     14,338 | 17.1 ms |  29.1 ms |
| Mains   | `fsync`         |           1 |        442 |  2.2 ms |   3.4 ms |
| Mains   | `fsync`         |          16 |      3,756 |  4.0 ms |   9.3 ms |
| Mains   | `fsync`         |          64 |     10,400 |  5.5 ms |  13.7 ms |
| Mains   | `fsync`         |         256 |     13,909 | 17.3 ms |  32.0 ms |
| Battery | `open_datasync` |           1 |        606 |  1.6 ms |   2.5 ms |
| Battery | `open_datasync` |          16 |      3,726 |  4.1 ms |   8.2 ms |
| Battery | `open_datasync` |          64 |      5,243 | 11.8 ms |  19.5 ms |
| Battery | `open_datasync` |         256 |      5,824 | 43.0 ms |  70.2 ms |
| Battery | `fsync`         |           1 |        401 |  2.5 ms |   3.9 ms |
| Battery | `fsync`         |          16 |      2,989 |  5.1 ms |   9.5 ms |
| Battery | `fsync`         |          64 |      5,156 | 12.0 ms |  19.5 ms |
| Battery | `fsync`         |         256 |      5,466 | 45.1 ms | 115.5 ms |

`open_datasync` is PostgreSQL's default on Windows, but the drive may hold such
writes in a volatile cache. `fsync` also flushes that cache, so it is the honest
figure for surviving a power failure.

Recovery of a log with 100,000 commands, median of five starts:

| Power   | Rebuild the state | Process start until requests are accepted |
| ------- | ----------------: | ----------------------------------------: |
| Mains   |            0.56 s |                                     1.1 s |
| Battery |             1.6 s |                                     3.2 s |

### Matching engine

`npm run bench`, on the same laptop on battery power. Throughput is the median of
seven runs of 500,000 commands.

| Scenario                                       | Commands/s | Orders/s |    p50 |    p99 |
| ---------------------------------------------- | ---------: | -------: | -----: | -----: |
| Mixed flow, about 200 price levels             |  1,527,227 |  917,198 | 0.6 µs | 2.2 µs |
| Limit and cancel, tens of thousands of levels  |    300,047 |  149,998 | 3.5 µs | 7.7 µs |

Orders/s excludes cancels. Latency is per command and includes about 0.2 µs of
timer cost at 0.1 µs resolution.

## Project structure

```text
packages/
  engine/       src, tests, bench
  exchange/     src, tests
  server/
    migrations/   plain SQL, applied in order at startup
    src/
      main.ts         process entry point and signals
      server.ts       startup and shutdown order
      sequencer.ts    ordering, batching, idempotency and recovery
      state.ts        exchange and token index, rebuilt from the log
      log-format.ts   versioned encoding of commands
      database/       command log, writer lock and migrations
      http/           routes, validation and error format
    dev/          local PostgreSQL and process helpers
    bench/        HTTP load generator and recovery measurement
    tests/        unit, integration, crash
```

## Limitations

- **Recovery replays the whole log.** There are no snapshots, so startup time grows
  with the number of commands ever processed.
- **State grows without bound.** Every order result is kept in memory, because its
  client order ID stays reserved forever. Memory runs out long before the hard cap
  of 16 million orders.
- **No rate limits.** Anyone who can reach the server can open accounts and fill
  the log. Tokens neither expire nor can they be revoked. TLS is left to a proxy.
- **One symbol, one writer, no failover.** A second instance waits for the lock and
  then exits.
- **Durability is that of PostgreSQL.** The tests kill the server process and break
  connections, but do not simulate power loss or a failing disk.
- No self-trade prevention, fees, deposits, withdrawals, or amend, stop, post-only,
  fill-or-kill and iceberg orders.
- The latency figures come from a closed loop on one machine. They exclude network
  time and understate the delays that clients with a fixed send rate would see.
