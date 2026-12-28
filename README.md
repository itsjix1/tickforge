# Tickforge

A simulated exchange for one cash/asset pair. Fake money only.

Tickforge consists of a deterministic matching engine, an exchange core that adds
accounts and settlement, and a server that makes both durable with PostgreSQL and
publishes live market data over WebSocket. Trading bots bring the market to life,
and a web interface in English and Arabic shows how prices form.

| Package                                  | Purpose                                                       |
| ---------------------------------------- | ------------------------------------------------------------- |
| [`@tickforge/engine`](packages/engine)     | Limit order book with price-time priority. Pure, no dependencies. |
| [`@tickforge/exchange`](packages/exchange) | Accounts, reservations and settlement. Pure, uses the engine. |
| [`@tickforge/protocol`](packages/protocol) | Types and [documentation](packages/protocol/README.md) of the messages. |
| [`@tickforge/server`](packages/server)     | HTTP API, WebSocket stream, command log and recovery.         |
| [`@tickforge/client`](packages/client)     | Typed client for browsers and Node.js.                        |
| [`@tickforge/bots`](packages/bots)         | Trading bots that use only the public API.                    |
| [`@tickforge/web`](packages/web)           | Web interface, built with React and Lightweight Charts.       |

## Getting started

Requires Node.js 22.18 or later. Nothing else needs to be installed: development
and tests use a real PostgreSQL 18 from the `embedded-postgres` package. It
listens on a free loopback port and keeps its files in the gitignored `.data`
directory.

```sh
npm install
npm run demo           # builds the web interface, then runs PostgreSQL, the server and the bots
```

Then open the printed address, by default <http://127.0.0.1:3000>. The bots trade
only while somebody is watching, so a new market is empty for the first seconds.
`npm run watch:market` shows the same market in a terminal. Ctrl+C stops everything: the bots
cancel their orders first, then the server and the database stop. The market is
kept in `.data/demo` and continues with the next start. In `cmd.exe`, npm may then
ask `Terminate batch job (Y/N)?`; both answers are fine.

```sh
npm run dev            # local PostgreSQL and the server, without bots
npm run bots           # the bots alone, against a running server; needs BOT_SECRET
npm run dev:web        # the web interface with hot reload, against a running server
npm run check          # lint, type-check and all tests, including those in a browser
npm run test:e2e       # only the browser tests, with the installed Microsoft Edge
npm run bench          # matching engine benchmark
npm run bench:server   # end-to-end HTTP benchmark, about 90 seconds
npm run bench:stream   # delay of the stream, about one minute
```

To run against any other PostgreSQL, for example a hosted one:

```sh
npm run build
export DATABASE_URL=postgresql://user:password@host/database
export BOT_SECRET=$(node -p "crypto.randomBytes(32).toString('base64url')")   # keep it
npm start
```

In PowerShell, set variables with `$env:DATABASE_URL = 'postgresql://...'`.

`npm start` runs the server and the bots together. The bots are a process of their own,
which does not get the address of the database. If it crashes it is started again, at
first after one second and at most a minute later. On `SIGTERM` the bots cancel their
orders first, then the server completes what it has accepted and exits with code 0.
`npm run start:server` runs the server alone.

The build includes the web interface, which the server then delivers at `/`.
The server creates its tables on first start. It needs a direct connection: a
pooler in transaction mode does not support the session lock described below.

### Configuration

| Variable              |     Default | Meaning                                                  |
| --------------------- | ----------: | -------------------------------------------------------- |
| `DATABASE_URL`        |    required | PostgreSQL connection URL. A connection to another computer is always encrypted, and its certificate is verified, unless it has `sslmode=disable`. |
| `HOST`                | `127.0.0.1` | Address to listen on                                     |
| `PORT`                |      `3000` | Port to listen on; `0` picks a free one                  |
| `LOG_LEVEL`           |      `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` |
| `MAX_QUEUE`           |      `5000` | Commands in progress before new ones get a 503           |
| `DATABASE_TIMEOUT_MS` |     `10000` | Time after which a commit counts as unknown              |
| `DATABASE_IDLE_MS`    |         `0` | Closes the database connection after this long without commands; zero keeps it |
| `LOCK_TIMEOUT_MS`     |     `10000` | Time to wait for another instance to stop                |
| `DEMO_CASH`           |   `1000000` | Opening cash of a demo account                           |
| `DEMO_ASSET`          |     `10000` | Opening asset balance of a demo account                  |
| `WEB_ROOT`            | `packages/web/dist` | Built web interface. Without a build there is only the API. |
| `STREAM_BOOK_INTERVAL_MS` |   `100` | Shortest time between two updates of book and candles    |
| `STREAM_HEARTBEAT_MS` |     `15000` | Time between heartbeats                                  |
| `STREAM_MAX_CONNECTIONS` |   `1000` | WebSocket connections at the same time                   |
| `STREAM_MAX_SUBSCRIPTIONS` |    `7` | Subscriptions per connection                             |
| `STREAM_MAX_BUFFER_BYTES` | `1048576` | Unsent data after which a slow client is disconnected  |
| `STREAM_ALLOWED_ORIGINS` |     empty | Other origins whose web pages may connect, separated by commas |
| `STREAM_MAX_CONNECTIONS_PER_IP` | `50` | WebSocket connections of one address at the same time |
| `RATE_LIMIT_NEW_CONNECTIONS_PER_IP` | `60` | New WebSocket connections of one address per minute |
| `RATE_LIMIT_NEW_ACCOUNTS_PER_IP` | `20` | New accounts of one address per hour                |
| `RATE_LIMIT_REQUESTS_PER_IP` | `6000` | HTTP requests of one address per minute              |
| `RATE_LIMIT_REQUESTS_PER_ACCOUNT` | `1800` | HTTP requests with one account's token per minute |
| `SEASON_LENGTH_MINUTES` |       `0` | Length of a season, for example `10080` for a week; `0` for no schedule |
| `SEASON_MAX_COMMANDS` |         `0` | Commands after which a season ends; `0` for no such limit |
| `CLIENT_IP_HEADER`    |       empty | Header in which the proxy in front sends the address of the client, such as `CF-Connecting-IP` |
| `TRUSTED_PROXIES`     |       empty | Addresses or ranges, such as `10.0.0.0/8`, whose `X-Forwarded-For` counts |

`npm run demo` gives new accounts 100,000,000 in cash, so that both sides of the
market are worth about the same, and logs only warnings. It passes all variables on.
For example, `SEASON_LENGTH_MINUTES=10 npm run demo` shows several [seasons](#seasons)
within an hour, but the first one also ends the market that was kept in `.data/demo`.

## API

Bodies and responses are JSON. Endpoints marked with a key need the header
`Authorization: Bearer <token>`.

| Endpoint                    |     | Purpose                                                       |
| --------------------------- | --- | ------------------------------------------------------------- |
| `POST /v1/accounts`         |     | Open a demo account. The token is returned only here. With a token of its own in the header, a client can repeat the request without opening a second account. |
| `GET /v1/account`           | 🔑  | Own balances, split into available and reserved               |
| `GET /v1/account/profile`   | 🔑  | Own name, kind (`person` or `bot`) and opening balance        |
| `POST /v1/account/bot`      | 🔑  | Label the own account as a bot, for good                      |
| `POST /v1/orders`           | 🔑  | Place a `limit`, `ioc` or `market` order                      |
| `DELETE /v1/orders/:id`     | 🔑  | Cancel an own open order                                      |
| `GET /v1/orders`            | 🔑  | Own open orders, oldest first (`limit` to 1000, `after` an ID) |
| `GET /v1/book`              |     | Aggregated depth (`levels` to 100)                            |
| `GET /v1/trades`            |     | Recent trades, newest first (`limit` to 1000)                 |
| `GET /v1/candles`           |     | OHLCV candles, oldest first (`interval` of `1m`, `5m` or `15m`, `limit` to 1000, `before` a time) |
| `GET /v1/leaderboard`       |     | People and bots by return, the best 50 of each. With a key also the own rank. |
| `GET /v1/seasons`           |     | The current season and the 20 latest finished ones            |
| `GET /v1/seasons/:number`   |     | Final leaderboard of one of these finished seasons            |
| `GET /v1/stream`            |     | WebSocket stream, see below                                   |
| `GET /v1/client`            |     | The own address, as the limits see it                         |
| `GET /health`               |     | 200 when commands are accepted or another instance has to stop first, otherwise 503 |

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

An order can also name the `season` it is meant for. In any other season it is refused
with `SEASON_ENDED`. Clients that repeat orders should use this. The end of a season
releases all client order IDs, so a late repetition could otherwise trade in the new
market. The web interface and the bots do so.

Cancelling twice is harmless: the second attempt reports `ORDER_NOT_OPEN`.
Opening an account is not idempotent. If that response is lost, open another one.

### Limits

Requests above a limit get a 429 with the header `Retry-After` in seconds. They are
refused before anything is executed, so they can be sent again. An allowance grows
back evenly: with 60 per minute, one more is allowed every second, and after a quiet
minute all 60 may come at once. Zero switches a limit off. `/health` is not limited.

- **New accounts and WebSocket connections** have much lower limits than other
  requests, because each account stays in the log and each connection costs work for
  every trade.
- **One address can be many people,** for example in an office. The limits per
  address are therefore generous. An IPv6 network of size /64 counts as one address.
- **Bots** wait as long as `Retry-After` says and send the same command again. All
  bots with their default cap of 20 commands per second stay below the limits. For
  the highest cap of 200, `RATE_LIMIT_REQUESTS_PER_IP` must be raised, or the bots
  trade more slowly.
- **The web interface** says in plain words what happened and when to try again.

**Behind a proxy,** all connections come from the proxy, so all clients would share
the limits of a single address. There are two ways to tell them apart:

- `CLIENT_IP_HEADER` names a header that the proxy sets on every request and never takes
  over from a client. If it is missing or repeated, the address of the connection counts.
- `TRUSTED_PROXIES` names proxies that append to `X-Forwarded-For`. The header is read
  from its end up to the first address that is not a trusted proxy, so nothing a client
  writes into it counts.

Without either, such headers are ignored, and the log says so once.
`npm run check:address -- https://your-service.example` sends forged headers to a running
server and reports whether one of them works. Addresses are kept in memory for as long as
a limit needs them. They are neither logged nor stored.

### Profiles and leaderboard

The server gives every account a friendly name, such as `Autumn Rabbit 276`. It is
derived from the order in which accounts were opened, so it needs no storage and
cannot contain text from users.

The return compares the total value of an account with its value when it was opened.
Assets count at the reference price, then and now. An account opened before the
first trade starts at the price of that trade. The leaderboard contains only
accounts that have traded, and publishes names, ranks and returns but no IDs or
balances. Amounts are computed exactly with `bigint`.

The **reference price** is the median price of the last 5,000 units traded. Every
unit counts once, so a trade of a few units at an extreme price does not set it. To
move it out of the range of recent prices, somebody has to trade more than 2,500
units at other prices. The window is measured in units and not in time, because a
single trade after a quiet night would otherwise be alone in it. Until 5,000 units
were traded, the rest of the window counts as traded at the first price. The
reference price is computed from the log alone, so a restart does not change it.

### Seasons

By default a market runs forever. With `SEASON_LENGTH_MINUTES`, `SEASON_MAX_COMMANDS`
or both, it runs in seasons, and whichever limit is reached first ends one.

| At the end of a season | |
| ---------------------- | --- |
| Kept                   | Accounts with ID, token, name and bot label; the final leaderboard with the best 50 people and bots |
| Reset                  | Balances, to `DEMO_CASH` and `DEMO_ASSET`                       |
| Removed                | Orders, trades, candles, client order IDs and the log           |

- **By schedule,** seasons end at multiples of their length in UTC, a weekly season on
  Monday at 00:00. They do not drift, and a server that was off at that time ends
  the season when it starts. A season that would last less than half of its length
  gets the next end instead.
- **By size,** a season ends after the batch that reaches the limit, so it can exceed
  it by up to 1,000 commands. Accounts carried over do not count.
- **During the change** commands get a 503 with the code `UNAVAILABLE`. Streams close
  with code 1012, and clients reconnect to the new season.
- **Numbers continue.** Sequence numbers, order IDs and trade IDs are never used again,
  so nothing old can be mistaken for something new.
- **Switching seasons on** for a market that is already older than a season ends that
  season at once.

### Errors

Every error has the form `{"error":{"code":"...","message":"..."}}`.

| Status | Codes                                                                                 |
| -----: | ------------------------------------------------------------------------------------- |
|    400 | `VALIDATION_ERROR`, `BAD_REQUEST`                                                     |
|    401 | `UNAUTHORIZED`                                                                        |
|    404 | `NOT_FOUND`, `ORDER_NOT_FOUND` (also for orders of other accounts)                    |
|    409 | `CLIENT_ORDER_ID_CONFLICT`, `ORDER_NOT_OPEN`, `SEASON_ENDED`                          |
|    413 | `PAYLOAD_TOO_LARGE`                                                                   |
|    415 | `UNSUPPORTED_MEDIA_TYPE`                                                              |
|    422 | `INSUFFICIENT_CASH`, `INSUFFICIENT_ASSET`, `NOTIONAL_TOO_LARGE`, `SUPPLY_EXCEEDED`, `CAPACITY_REACHED` |
|    426 | `UPGRADE_REQUIRED` (`/v1/stream` without WebSocket)                                   |
|    429 | `RATE_LIMITED`, `TOO_MANY_ACCOUNTS`, `TOO_MANY_CONNECTIONS` (not executed, see `Retry-After`) |
|    500 | `INTERNAL_ERROR`                                                                      |
|    503 | `QUEUE_FULL`, `UNAVAILABLE` (not executed), `OUTCOME_UNKNOWN` (retry to find out)     |

## Live market data

`/v1/stream` is a WebSocket endpoint with public channels for the order book,
trades, candles and the number of viewers, and a private channel for an account's
orders, fills and balances. The [protocol documentation](packages/protocol/README.md)
describes every message.

- **Only facts.** A message is sent after its commands were committed and applied.
- **No silent gaps.** Each channel starts with a snapshot, and every update names
  the sequence number it continues from. Heartbeats repeat the current numbers.
- **Book and candles are conflated** at a configurable interval. **Trades never
  are:** each one is delivered with its own ID, price and quantity.
- **Slow clients** have a bounded buffer. When it is full they are disconnected with
  code 4002. Neither the sequencer nor other clients wait for them.
- **Private data** needs the API token in the first message. Tokens in the URL are
  refused, because URLs end up in logs.
- **Web pages** can connect if this server delivered them, or from allowed origins.
  Other programs send no origin and are accepted.

Candles are part of the state that is rebuilt from the command log. They use the
time recorded with each command, so a restart gives identical candles. A trade
recorded with an earlier time than the last one, because the server's clock was
set back, counts towards the current candle. Periods without trades have none.

### Client

```ts
import { HttpClient, StreamClient } from '@tickforge/client';

const stream = new StreamClient({
  baseUrl: 'http://127.0.0.1:3000',
  channels: [{ channel: 'book' }, { channel: 'trades' }],
  handlers: {
    onBook: (book) => console.log(book.bids[0], book.asks[0]),
    onTrades: ({ trades, missed }) => console.log(trades, missed),
  },
});
stream.start();

const http = new HttpClient({ baseUrl: 'http://127.0.0.1:3000', token });
await http.placeOrder({ clientOrderId: 'a-1', type: 'limit', side: 'buy', price: 100, quantity: 1 });
```

The stream client keeps a sorted local book. After a gap it asks for a new
snapshot, and after a lost or silent connection it reconnects with exponential
backoff and jitter. Trades and fills are reported once, also across connections.
If more trades were missed than a snapshot holds, it says how many.

## Web interface

The server delivers the built files from its own origin, so the page needs no
cross-origin access. All money is fake and all prices are simulated, and the page
says so on every screen.

- **Trading:** candlestick chart, order book with depth, recent trades, order form,
  open orders and own fills. Choosing a price in the book fills the form.
- **Portfolio, leaderboard and help,** with a short tour for beginners.
- **Seasons.** Every screen shows the season and the time left, by the server's clock.
  A message explains the new balances, also to somebody who was away at the change.
  The leaderboard screen also shows the final results of earlier seasons.
- **Unknown outcomes.** An order without an answer is sent again with the same
  `clientOrderId` until its result is known, also after a reload of the page.
- **Exact amounts.** Prices are ticks of 0.01, so 10,080 is shown as 100.80. Amounts
  are formatted and added up as integers.
- **Few updates.** Stream messages are collected and shown once per animation frame,
  and only the parts that show the changed data render again.
- **Viewers.** The page counts as a viewer only while its tab is visible.
- **Languages.** Arabic has a mirrored layout. The chart, numbers and prices stay
  left-to-right.
- **Security.** The Content-Security-Policy allows only files and connections of the
  same origin, and neither inline scripts nor inline style sheets. The account's
  token is kept in the browser's local storage.

The interface targets WCAG 2.2 AA. It works with the keyboard alone, respects reduced
motion and fits windows from 360 pixels.

Charts are drawn by [TradingView Lightweight Charts™](https://www.tradingview.com/)
(Apache License 2.0). The fonts are Hanken Grotesk and IBM Plex Sans Arabic (SIL Open
Font License 1.1). The build contains the license texts in `licenses.txt`.

## Bots

The bots run in their own process with ordinary accounts and no privileges. They
trade around a simulated fair price: a seeded random walk that returns to its mean.
No real market data is involved.

- **Market makers** quote four levels on both sides. With too much of the asset
  they lower their prices and make smaller bids, down to none, and vice versa.
- **Random traders** buy and sell small amounts, some at once and some patiently.
- **Trend followers** compare a fast and a slow moving average of the trades.

Each bot sends one command at a time and tracks what it can pay for. One rate cap
covers all commands of all bots, including cancels. When nobody has watched the
market for a while, the bots cancel their orders and send nothing, so the log does
not grow. The server's `viewers` channel provides the count; the bots mark their
own connection as not viewing. They label their accounts as bots, so that the
leaderboard ranks them separately. After a crash they cancel leftover orders at the next
start.

The bots store nothing. The token of each bot is an HMAC-SHA256 of its name with the key
`BOT_SECRET`, so the same secret always leads to the same accounts, on any computer and
however often they start. Opening an account with a token that already has one returns the
existing account. The server stores only hashes of the tokens, and a token reveals neither
the secret nor another token. Use another secret for every market.

| Variable                      |                 Default | Meaning                                |
| ----------------------------- | ----------------------: | -------------------------------------- |
| `TICKFORGE_URL`               | `http://127.0.0.1:3000` | Server, also for `watch:market`        |
| `BOT_MARKET_MAKERS`           |                     `2` | Number of market makers                |
| `BOT_RANDOM_TRADERS`          |                     `4` | Number of random traders               |
| `BOT_TREND_FOLLOWERS`         |                     `1` | Number of trend followers              |
| `BOT_ACTIVITY`                |                     `1` | Speed, from 0.01 to 100                |
| `BOT_MAX_COMMANDS_PER_SECOND` |                    `20` | Global cap, at most 200                |
| `BOT_IDLE_AFTER_MS`           |                 `10000` | Time without viewers before a pause    |
| `BOT_MEAN_PRICE`              |                 `10000` | Average of the fair price              |
| `BOT_SEED`                    |                     `1` | Seed of the price and of all decisions |
| `BOT_SECRET`                  |                required | At least 43 random characters; the demo makes its own |

## Exchange rules

- **Integers only.** Prices go up to 1,000,000,000 and quantities up to
  500,000,000. Their product and the total supply of cash and assets must be safe
  integers (at most 2^53 - 1), so no balance can ever lose precision.
- **Reservations.** A limit or IOC buy reserves price times quantity and a sell
  reserves its quantity. Trades settle from the reservation. Cancels, unfilled IOC
  remainders and price improvement return to the available balance at once.
- **Market buys** are priced against the current book. If the exact cost exceeds
  the available cash, the whole order is rejected.
- **No self-trades.** If an order would trade with a resting order of the same
  account, matching stops there. The rest of the incoming order is cancelled with
  the reason `selfTrade`, also for a limit order, and the resting order stays. What
  was filled before that point remains filled.
- **Ownership.** Only the owner can cancel an order. To anyone else it looks as if
  the order did not exist.

## Durability

The state of a season is stored only in `command_log`, an append-only table with one
versioned row per command. Balances, orders, results, candles and token hashes are
rebuilt from it. `finished_seasons` holds the final leaderboards of earlier seasons.

The version of a row also names the rules under which it was executed. In version 1
an account could trade with itself, since version 2 it cannot. A log may contain
both, and every row is replayed under its own rules, so a rule can change without
changing the past.

1. **One order.** A sequencer takes waiting commands in batches and numbers them.
   A command's sequence number is also the ID of the order or account it creates.
2. **Commit first.** The batch is written in one transaction. Only after
   PostgreSQL has confirmed the commit are the commands applied and answered.
   Commands that arrive in the meantime form the next batch.
3. **Never guess.** If a commit fails, times out or loses its connection, waiting
   clients get a 503. After a new connection the state in memory, which holds only
   confirmed commits, is compared with the log and continued from there. If the two
   differ, it is discarded and the log is replayed.
4. **One writer.** The connection that writes also holds a PostgreSQL advisory
   lock. Without the lock there is no connection to write with. Once a new
   connection has the lock, the old session has ended, so an uncertain commit is
   either visible in the log or will never be.
5. **Sleep.** A hosted database may suspend itself and end an idle connection. That is
   no failure: market data stays available from memory, and nothing keeps the database
   awake. The next command connects again, takes the lock, compares the state with the
   log and is then executed. Clients are told if that takes longer than 300 ms.
6. **Startup.** The server listens at once, but answers with 503 until the log of the
   season has been replayed. It refuses to start on a gap, an unknown version or a
   malformed row. If another instance still holds the lock it waits, and reports itself
   as healthy, so that a host can start the new instance before it stops the old one.
7. **Shutdown.** On Ctrl+C or `SIGTERM` the server refuses new commands, completes
   the accepted ones, answers them and releases the lock.

**A new season** begins in one transaction. It stores the final leaderboard together with
the last sequence number of the old season, and writes one row for every account into
the log. Rows up to that number no longer count. A crash before the commit therefore
leaves the complete old season and a crash after it the complete new one. If the outcome
is unknown, the server reads the database again, as after any other commit.

Only then are the old rows deleted, in small steps between other commands. If that is
interrupted, the next start continues. Triggers in the database refuse to delete a row of
the current season, and to change any row or any final leaderboard.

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
- **Refused makers:** `submit` accepts a function that decides whether the order may
  trade with a resting order. At the first refusal the remainder is cancelled with
  reason `refusedMaker`. The exchange uses this against self-trades.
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
- **Old logs:** a log written by an earlier version, with 42 self-trades, must give
  exactly the results and the state that were recorded at that time.
- **API:** integration tests against real PostgreSQL.
- **Failures:** a proxy between server and database withholds, drops or cuts
  traffic at exact points, for example after a commit but before its confirmation.
- **Limits:** forged and forwarded addresses, each limit alone, the time a client is
  told to wait, and bots that trade below limits far too low for them.
- **Seasons:** resets by size and by schedule, with old logs and over several seasons.
  The server is killed before and after each of the five statements of a reset, and
  eight times at random moments between many resets under load. It must always continue
  with the complete old season or the complete new one.
- **Crashes:** the server runs as a child process, is killed eight times at random
  moments under concurrent load and restarted. Every acknowledged result must
  match a clean replay of the log, and retrying every order must create no
  duplicate.
- **Stream:** clients that join under load must see every trade once and end with
  the server's book. Other tests cover slow clients, limits, origins, invalid
  messages, and that private data reaches only its owner.
- **Client:** its book must equal the server's after random activity with 10% of the
  messages lost, after disconnects and after a server restart.
- **Bots:** tests against a real server check the balances, the rate cap, pausing
  and resuming, restarts, and cleaning up after a crash.
- **Web interface:** unit tests cover formatting, the order form, profit and retries.
  Playwright drives the built page in Microsoft Edge against a real server: trading
  alone and between two people, lost answers, a crash of the server, an unknown token,
  a new season while the page is open, both languages, a 360 pixel window, and automated
  accessibility checks.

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

### Stream

`npm run bench:stream` measures the time from the confirmed commit of a trade until
a client has received it. The conditions are those above, on mains power. An order
every 10 ms causes one trade each, for 12 seconds. Every client receives the book,
trades and one-minute candles. The clients run in four other processes on the same
laptop. The figures are the medians of three runs.

| Clients | Delay p50 | Delay p99 | Order round trip p50 | Order round trip p99 |
| ------: | --------: | --------: | -------------------: | -------------------: |
|       1 |    0.5 ms |    1.0 ms |               2.9 ms |               5.2 ms |
|     100 |    4.2 ms |   20.2 ms |               4.8 ms |              15.4 ms |
|     500 |   14.2 ms |   40.8 ms |               9.0 ms |              38.0 ms |

Trades are sent at once. Changes of the book and candles wait up to 100 ms longer
because of conflation. Orders become slower with many clients, because sending to
them shares a thread with the sequencer.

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
  protocol/     message types and documentation
  client/
    src/          HTTP client, stream client, local order book
    cli/          terminal view of the market
  bots/
    src/          process, rate cap, tokens, fair price
      strategies/   market maker, random trader, trend follower
  host/         runs the server and the bots with one command
  server/
    migrations/   plain SQL, applied in order at startup
    src/
      run.ts          process, signals and shutdown order
      server.ts       startup and shutdown order
      sequencer.ts    ordering, batching, idempotency and recovery
      limits.ts       rate limits and the address of a client
      state.ts        exchange, candles and token index, rebuilt from the log
      seasons.ts      end of a season and beginning of the next
      reference-price.ts  median price of recent volume, for valuations
      log-format.ts   versioned encoding of commands
      database/       command log, writer lock and migrations
      http/           routes, validation and error format
      stream/         channels, connections, limits and slow clients
    dev/          local PostgreSQL, demo and process helpers
    bench/        HTTP load, recovery and stream measurements
    tests/        unit, integration, crash
  web/
    src/
      market/       live data, candles and order submission, without React
      lib/          formatting, order form rules, storage
      components/   chart, order book, order form and other parts
      screens/      welcome, trade, portfolio, leaderboard, help
      i18n/         English and Arabic texts
      styles/       colors, layout, fonts
    tests/        unit
    e2e/          browser tests and screenshots
```

## Limitations

- **Recovery replays the whole log of the season.** There are no snapshots, so startup
  time grows with the number of commands.
- **Without seasons, log and state grow without bound.** Every order result is kept in
  memory, because its client order ID stays reserved until the season ends. Memory runs
  out long before the hard cap of 16 million orders. A public market should therefore set
  `SEASON_MAX_COMMANDS`, for example to 1,000,000.
- **Accounts are never removed,** also if nobody uses them any more. Each one costs a row
  in every new season.
- **A finished season cannot be replayed,** because its log is deleted. Only the final
  leaderboard remains. The deletion frees space for new rows, but PostgreSQL does not
  necessarily return it to the operating system.
- **Publishing shares a thread with the sequencer.** Hundreds of clients on a busy
  market delay orders, as the benchmark shows.
- **The log grows while somebody watches the demo.** With default settings the bots
  send roughly ten commands per second. A forgotten browser tab or `watch:market` keeps
  them busy.
- **Viewers are counted by what clients say.** The count is a convenience for the
  bots and not protected against false information.
- **Bots label themselves.** A program that does not is ranked among people.
- **Returns can still be influenced.** Self-trades are prevented per account, but
  nothing stops one person from opening two accounts and trading between them. With
  more than 2,500 units, or patience, they can move the reference price, or pass
  profits from one account to the other. Every such trade has to cross the orders of
  others at better prices first, which makes it costly while the bots are quoting.
- **The reference price lags** behind sudden moves, and the first trade of a market
  sets it alone until enough units were traded.
- **An account lives in one browser.** Its token cannot be recovered or moved to another
  device from the interface.
- **Older servers cannot read newer logs.** They refuse a log that contains rows of a
  later version. Logs from before remain readable.
- **Candles reach back at most 10,000 periods** per interval, about a week for `1m`.
- **No CORS headers.** Allowed web pages can use the stream, but not yet the HTTP API
  from another origin.
- **Rate limits only slow abuse down.** They are kept in memory, so a restart resets
  them, and somebody with many addresses gets many allowances. They do not replace
  protection against floods in front of the server.
- **Tokens neither expire nor can they be revoked.** TLS is left to a proxy.
- **One symbol, one writer, no failover.** A second instance waits for the lock and
  then exits.
- **Durability is that of PostgreSQL.** The tests kill the server process and break
  connections, but do not simulate power loss or a failing disk.
- No fees, deposits, withdrawals, or amend, stop, post-only,
  fill-or-kill and iceberg orders.
- The latency figures come from a closed loop on one machine. They exclude network
  time and understate the delays that clients with a fixed send rate would see.
