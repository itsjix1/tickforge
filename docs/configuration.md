# Configuration

All settings are environment variables. [`.env.example`](../.env.example) explains the
most important ones, and [`render.yaml`](../render.yaml) has values for a small instance.

## Server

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
| `PUBLIC_URL`          | `RENDER_EXTERNAL_URL` | Address of the page for visitors. Allowed as an origin of the stream, and used in links to the preview image. |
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
For example, `SEASON_LENGTH_MINUTES=10 npm run demo` shows several [seasons](architecture.md#seasons)
within an hour, but the first one also ends the market that was kept in `.data/demo`.

## Bots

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
