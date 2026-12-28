# Stream protocol, version 1

Live data is served over WebSocket at `/v1/stream`. All messages are JSON text. The
types in [`src/stream.ts`](src/stream.ts) and [`src/market.ts`](src/market.ts) are
the exact reference; `@tickforge/client` implements everything described here.

The server names the version in its first message. The version changes only when
existing clients would break, so clients must ignore unknown message types and
fields. The server is strict: it refuses unknown fields.

## Connecting

```text
server  {"type":"hello","version":1,"heartbeatMs":15000,"time":...,"season":{"number":3,...}}
client  {"type":"auth","token":"tf_..."}                       only for private data
server  {"type":"authenticated","accountId":7}
client  {"type":"subscribe","channel":"book"}
server  {"type":"snapshot","channel":"book","sequence":41,"bids":[...],"asks":[...]}
server  {"type":"update","channel":"book","previous":41,"sequence":42,"bids":[...],"asks":[]}
```

`auth` must be the first message, or is left out for public data. The token never
belongs in the URL: any query string is refused.

`hello` also contains the time of the server and the current season with its number, its
start and, if known, its end. When a season ends, the server closes every connection with
code 1012. If the number in the next `hello` is different, the market has started again:
discard all trades, orders, fills and candles from before.

Refused upgrades are answered with the error format of the HTTP API:

| Status | Code                   | Reason                                     |
| -----: | ---------------------- | ------------------------------------------ |
|    400 | `VALIDATION_ERROR`     | The URL has a query string                 |
|    403 | `ORIGIN_NOT_ALLOWED`   | The page is from another, not allowed origin |
|    404 | `NOT_FOUND`            | Wrong path                                 |
|    429 | `TOO_MANY_CONNECTIONS` | The limit of this address is reached; see `Retry-After` |
|    503 | `UNAVAILABLE`          | The server is starting, recovering or stopping |
|    503 | `TOO_MANY_CONNECTIONS` | The limit of the server is reached         |

Browsers hide this answer from web pages. A page can send a plain `GET` to the same
address: it answers 429 with `Retry-After` while the limit is reached, 503 while the
server is not ready, and otherwise 426.

If the server's database was suspended, commands wait until it is awake. The server says
so if it takes longer than 300 ms, and again when it is over. Market data stays valid.

```json
{"type":"waking","isWaking":true}
```

## Channels

Messages to the server are `auth`, `subscribe` and `unsubscribe`. The last two name
a channel, and `candles` also an `interval` of `1m`, `5m` or `15m`.

| Channel   | Snapshot                                        | Update                                  | Sequence       |
| --------- | ----------------------------------------------- | --------------------------------------- | -------------- |
| `book`    | Best 100 levels per side                        | Changed levels; quantity 0 removes one  | Counter        |
| `trades`  | Last 100 trades, oldest first, reference price  | Every new trade, reference price        | Last trade ID  |
| `candles` | Last 100 candles, oldest first                  | New and changed candles                 | Last trade ID  |
| `viewers` | Number of viewers                               | New number                              | Counter        |
| `account` | Balances, up to 1,000 open orders, last 100 fills | Balances, changed orders, every new fill | Counter      |

- **Book, candles and viewers** describe a state. Changes within the configured
  interval, 100 ms by default, are combined into one update.
- **Trades and account** updates are sent at once. One message can hold several
  trades or fills, but none is ever dropped or merged.
- **Account** needs authentication and concerns only the authenticated account. An
  order that changed several times appears once, in its last state. If the rest of
  it was cancelled because it would have traded with an own order, `cancelReason` is
  `selfTrade`. Self-trades from before this rule are two fills with one trade ID.
- **The reference price** is the median price of the last 5,000 units traded, which
  the leaderboard uses to value assets. Only trades change it.
- **Viewers** counts the connections that receive the book, trades or candles.
  Programs should subscribe with `"viewer":false` so that they are not counted.

## Sequence numbers

An update applies only if its `previous` equals the sequence of the local state.
Sequences may advance by more than one, so compare with `previous` and do not add 1.
If they differ, a message was missed: subscribe to the channel again. The answer is a
new snapshot, and updates that arrive before it must be ignored.

Counters start again when the server restarts, and the `account` counter also when
nobody is subscribed. They are valid only within one connection. Trade IDs are
permanent, also across seasons, and can be used to continue after a reconnect.

At least every `heartbeatMs` the server sends the current sequence of every
subscription. A client whose own number differs has missed the last message:

```json
{"type":"heartbeat","sequences":{"book":42,"candles:1m":1093}}
```

If nothing arrives for about two and a half intervals, the connection is dead. The
server also sends WebSocket pings and drops clients that do not answer.

## Limits and errors

| Limit                       | Value                                 | Consequence             |
| --------------------------- | ------------------------------------- | ----------------------- |
| Message size                | 4,096 bytes                           | Close 1009              |
| Messages from a client      | 30 at once, then 10 per second        | Close 4003              |
| New connections             | 60 per minute and address by default  | Status 429              |
| Open connections            | 50 per address by default             | Status 429              |
| Subscriptions               | 7 by default                          | `SUBSCRIPTION_LIMIT`    |
| Unsent data for one client  | 1 MiB by default                      | Close 4002              |

A refused request is answered with `{"type":"error","code":"...","message":"..."}`.
The connection stays open after `SUBSCRIPTION_LIMIT`, `NOT_SUBSCRIBED` and a missing
authentication. It is closed after the other errors.

| Close code | Meaning                                       | What to do                   |
| ---------: | --------------------------------------------- | ---------------------------- |
|       1001 | The server is shutting down                   | Reconnect with backoff       |
|       1009 | The message was too large                     | Fix the client               |
|       1012 | The server rebuilds its state, or a season began | Reconnect with backoff    |
|       4000 | Invalid message                               | Fix the client               |
|       4001 | Unknown token                                 | Do not retry with this token |
|       4002 | The client read too slowly                    | Reconnect, subscribe to less |
|       4003 | Too many messages                             | Send less                    |
