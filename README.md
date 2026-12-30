# Tickforge

**A simulated stock exchange with fake money and real exchange mechanics, as an
installable web app with an Android package.** Visitors open a demo account with one click,
place orders and watch how prices form, while trading bots keep the market moving.

**[Live demo: tickforge-production.up.railway.app](https://tickforge-production.up.railway.app)**
(the first visit after a quiet period takes a few seconds, because the server sleeps when
nobody is there)

**[Download for Android: the latest release](https://github.com/itsjix1/tickforge/releases/latest)**

Behind the page are a deterministic matching engine, an exchange core with exact
settlement, a server that loses no confirmed order, and a live WebSocket stream. All of
it is TypeScript, and the only infrastructure is one PostgreSQL database.

![The trading screen with a price chart, the order book, the order form and recent trades](docs/images/trade.webp)

| Leaderboard of a season | On a phone, in Arabic |
| :---: | :---: |
| <img src="docs/images/leaderboard.webp" width="640" alt="The leaderboard, which ranks people and bots separately"> | <img src="docs/images/mobile-arabic.webp" width="220" alt="The trading screen on a phone, mirrored for Arabic"> |

## Install it as an app

The [live demo](https://tickforge-production.up.railway.app) runs in any current browser and
can be installed from there: with **Install app** on Android and on computers, and with
**Share → Add to Home Screen** in Safari on an iPhone. The app opens at once, also while the
server wakes up, and says clearly when prices are not live.

For Android there is also a small package, an APK in the
[latest release](https://github.com/itsjix1/tickforge/releases/latest). It shows the same site
on the whole screen as a Trusted Web Activity, and its source is in [`android/`](android).
There is one code base and no separate mobile interface.
[How installation, updates and signing work](docs/app.md)

## Run it on your computer

Requires Node.js 22.18 to 26. Nothing else has to be installed: the demo brings its own
PostgreSQL.

```sh
npm install
npm run demo
```

Then open <http://127.0.0.1:3000>. The bots trade only while somebody is watching, so a
new market is empty for the first seconds. Ctrl+C stops everything, and the next start
continues the same market.

## How it works

```mermaid
flowchart LR
  subgraph browser [Browser]
    web[Web interface]
  end
  subgraph service [One service, one start command]
    direction TB
    api[HTTP API and<br>WebSocket stream]
    seq[Sequencer<br>orders, batches, commits]
    core[Exchange core<br>accounts and settlement]
    engine[Matching engine]
    api -- commands --> seq
    seq -- "2. apply after the commit" --> core
    core --> engine
    core -- results and market data --> api
    bots[Bots<br>separate process]
  end
  db[(PostgreSQL<br>append-only log)]
  web <-- "orders and live data" --> api
  bots <-- "public API only" --> api
  seq -- "1. commit the batch" --> db
  db -. "replay at startup" .-> core
```

Every change is a command: open an account, place an order, cancel one. The sequencer
numbers the commands, writes them to an append-only log and applies them only after
PostgreSQL has confirmed the commit. Balances, order book, trades and candles live in
memory and are a pure function of that log.

| Package | Purpose |
| --- | --- |
| [`engine`](packages/engine) | Limit order book with price-time priority. Pure, without dependencies. |
| [`exchange`](packages/exchange) | Accounts, reservations and settlement. Pure, uses the engine. |
| [`protocol`](packages/protocol) | Types and [documentation](packages/protocol/README.md) of the stream messages |
| [`server`](packages/server) | HTTP API, stream, command log, recovery and rate limits |
| [`client`](packages/client) | Typed client for browsers and Node.js, with a local order book |
| [`bots`](packages/bots) | Market makers, random traders and trend followers |
| [`host`](packages/host) | Runs the server and the bots with one command |
| [`web`](packages/web) | Installable interface in English and Arabic, built with React and Lightweight Charts |
| [`android`](android) | Android package that shows the live site. Built with Gradle, not with npm. |

## Engineering decisions

- **The log is the truth.** Nothing is answered before it is committed, and the state can
  always be rebuilt. If the outcome of a commit is unknown, the server does not guess: it
  reads the log again. [Durability](docs/architecture.md#durability)
- **One writer, enforced by the database.** The connection that writes holds an advisory
  lock, so two instances can never both accept orders, not even during a deployment.
- **Safe retries.** Every order carries an ID chosen by the client. Sending it again
  returns the original result, also after a crash. [API](docs/api.md#retrying-safely)
- **Integers only.** Prices, quantities and balances are integers with checked limits, so
  no amount is ever rounded.
- **A database that may sleep.** When nobody trades, the server closes its connection and
  lets a serverless database suspend itself. The next order wakes it, takes the lock again
  and compares the state with the log. Visitors see "waking up" and not an error.
- **Offline without old prices.** The service worker stores the page and its assets from a
  fixed list, never an answer of the API. A new version waits until the visitor agrees and
  no order is in progress. [The installable app](docs/app.md)
- **Bots without privileges.** They use the public API from their own process, which does
  not even get the address of the database. Their tokens are derived from one secret with
  HMAC-SHA256, so they need no storage and return to the same accounts after every start.
- **No trust in forged headers.** The address of a client comes from one configured header
  or from trusted proxies. A script checks a running deployment for forgeries.
- **Seasons bound the log.** After a week, or a set number of commands, balances return to
  the start and the log begins anew in a single transaction. [Seasons](docs/architecture.md#seasons)

## Measured

Everything ran on one laptop: Intel Core i5-1145G7, 8 GB of memory, Windows 11, Node.js
26.14 and PostgreSQL 18.7. Load generator, server and database shared it, so network time
is not included. [All results and conditions](docs/benchmarks.md)

| What | Result | Conditions |
| --- | ---: | --- |
| Matching engine | 1.5 million commands/s | in memory, mixed flow, on battery |
| Durable commands over HTTP | 10,400/s, p99 13.7 ms | 64 connections, `fsync` on, mains power |
| Trade to subscriber | p50 4.2 ms, p99 20.2 ms | 100 clients, after the commit, mains power |
| Rebuild from 100,000 commands | 0.56 s | mains power |

The production build on the same laptop, with the settings of the
[deployment guide](docs/deployment.md#variables) and under hard limits of 512 MB and 0.1
processors (the database was not limited). These are not measurements of the live demo:

| What | Result | Conditions |
| --- | ---: | --- |
| Peak committed memory | 275 MB | server and bots together, 5 viewers |
| Processor time | 0.028 processors | 283 commands per minute, 5 viewers |
| Storage | 238 bytes per command | including the index |
| Start with a full season | 9.2 s, of which 3.6 s replay | 50,000 commands |

## Run it in production

```sh
npm run build
export DATABASE_URL=postgresql://user:password@host/database
export BOT_SECRET=$(node -p "crypto.randomBytes(32).toString('base64url')")   # keep it
npm start              # server, web interface and bots
```

[`.env.example`](.env.example) describes the important settings and how to load them from
a file.

- [Deployment](docs/deployment.md) on Railway and Neon, step by step
- [Configuration](docs/configuration.md) with every variable
- [API](docs/api.md) with limits, errors and the stream client
- [Architecture](docs/architecture.md) of the engine, durability, seasons, bots and tests
- [The installable app](docs/app.md): offline behavior, updates, and the Android package

### Development

```sh
npm run dev            # local PostgreSQL and the server, without bots
npm run dev:web        # the web interface with hot reload, against a running server
npm run watch:market   # the market in a terminal
npm run check          # lint, types and all tests, including those in a browser
npm run bench          # matching engine; also bench:server, bench:stream, bench:hosting
```

The browser tests use the installed Microsoft Edge on Windows, and elsewhere the Chromium
from `npx playwright install chromium`. GitHub Actions runs all checks on Linux.

## Limitations

- **One asset, one writer, no failover.** A second instance only waits for the lock.
- **Startup replays the season.** There are no snapshots, so the time grows with the log.
  Without a season limit, log and memory grow without bound.
- **A finished season cannot be replayed.** Its log is deleted, and only the final
  leaderboard remains.
- **An account lives in one browser.** There is no password. Whoever loses the token loses
  the account, and tokens neither expire nor can they be revoked.
- **Several accounts per person are possible.** Trades with oneself are prevented within
  an account, but not between two accounts of the same person, so a leaderboard can be
  influenced. Bots label themselves, and a program that does not is ranked among people.
- **Viewers are counted by what clients say.** The page stops counting when it is
  hidden or has had no input for ten minutes, but a program can claim to be watching and
  keep the bots trading.
- **The app needs a connection to trade.** Without one it opens, but shows no market. The
  Android package also needs an installed browser that supports Trusted Web Activities, such
  as Chrome.
- **Rate limits only slow abuse down.** They are kept in memory and per address. They do
  not replace protection against floods.
- **The live demo sleeps when nobody is there,** so the first visit after a quiet period takes
  a few seconds. Heavy use can exhaust its credit. [Details](docs/deployment.md#prices-and-limits)
- **Tested against crashes and lost connections,** but not against power loss or a failing
  disk.
- **Reduced on purpose:** no fees, deposits or withdrawals, and no amend, stop, post-only,
  fill-or-kill or iceberg orders.

## License and contact

[MIT](LICENSE) © Jix (itsjix1). Questions: <jixcontact1@gmail.com>

Charts are drawn by [TradingView Lightweight Charts™](https://www.tradingview.com/) (Apache
License 2.0). The fonts are Hanken Grotesk and IBM Plex Sans Arabic (SIL Open Font License
1.1). All prices are simulated. Nothing here is financial advice.
