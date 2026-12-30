# Architecture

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

## Seasons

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

In production, [`packages/host`](../packages/host) runs the server and keeps the bots
running as a child process. After a crash it starts them again, at first after one second
and at most a minute later. On `SIGTERM` the bots cancel their orders first, then the server
completes what it has accepted and exits with code 0.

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
- **Viewers.** The page counts as a viewer only while it is visible. It disconnects after
  a minute in the background, or after ten minutes without any input, says so, and continues
  with the next movement or key.
- **Return from the background.** A phone may freeze a page and drop its connection without
  a word. When the page is visible again, or the network is back, it replaces a connection
  that has been silent for too long at once, instead of waiting for a timeout.
- **Installable.** A service worker stores the page and its assets, and nothing from the
  API. Old prices are never shown as live. [The installable app](app.md)
- **Languages.** Arabic has a mirrored layout. The chart, numbers and prices stay
  left-to-right.
- **Security.** The Content-Security-Policy allows only files and connections of the
  same origin, and neither inline scripts nor inline style sheets. The manifest and the
  service worker need no exception. The account's
  token is kept in the browser's local storage.

The interface targets WCAG 2.2 AA. It works with the keyboard alone, respects reduced
motion and fits windows from 360 pixels.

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
  and resuming, restarts, and cleaning up after a crash. Repeated starts must not open
  more accounts.
- **Database sleep:** the connection is closed while idle and while orders are being
  placed. Nothing may be lost or executed twice.
- **Production process:** the bots crash twice and are started again, `SIGTERM` leaves an
  empty book and exit code 0, and the settings in the deployment guide are loaded for real.
- **Web interface:** unit tests cover formatting, the order form, profit and retries.
  Playwright drives the built page in a real browser against a real server: trading
  alone and between two people, lost answers, a crash of the server, an unknown token,
  a new season while the page is open, both languages, a 360 pixel window, and automated
  accessibility checks.
- **Installed app:** the browser tests list everything that the service worker has stored,
  open the page without a server and without a network, and update it while an order has no
  answer yet. On an emulated phone they check the return from the background, the space for
  notches, the size of touch targets and the instructions for iPhones.

## Project structure

```text
android/        Android package that shows the live site, and the script that signs it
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
  host/
    src/          one command for the server and the bots
    bench/        measurements on a small instance
  server/
    migrations/   plain SQL, applied in order at startup
    src/
      run.ts          process, signals and shutdown order
      sequencer.ts    ordering, batching, idempotency and recovery
      state.ts        exchange, candles and token index, rebuilt from the log
      seasons.ts      end of a season and beginning of the next
      limits.ts       rate limits
      client-address.ts  address of a client behind a proxy
      log-format.ts   versioned encoding of commands
      database/       command log, writer lock and migrations
      http/           routes, validation, error format and web files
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
    service-worker/  stores the page, so that it opens without the server
    public/       manifest, icons and other files with a fixed address
    tests/        unit
    e2e/          browser tests, screenshots and pictures of the README
```
