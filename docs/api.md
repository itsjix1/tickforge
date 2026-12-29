# API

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
| `GET /v1/stream`            |     | WebSocket stream, see [below](#live-market-data)                                   |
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

## Retrying safely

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
Opening an account can be repeated if the client chooses the token itself: `tf_` and 32
random bytes as base64url, sent as `Authorization: Bearer`. The first request creates the
account, and later ones return the same account with `Idempotent-Replay: true`.

## Limits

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

## Profiles and leaderboard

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

## Errors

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
orders, fills and balances. The [protocol documentation](../packages/protocol/README.md)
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
