# Deployment on Railway and Neon

The [live demo](https://tickforge-production.up.railway.app) is one service on
[Railway](https://docs.railway.com/) in Amsterdam, which runs the server, the web interface
and the bots. A free [Neon](https://neon.com/docs/introduction/plans) project in Frankfurt
holds the database. The statements about both services are from their documentation on
December 30, 2026.

## Steps

1. **Repository.** Push this repository to GitHub and wait until the workflow `Checks` has
   passed.
2. **Database.** Create a Neon project in the region *AWS Europe (Frankfurt)*. Open
   *Connect*, switch **Connection pooling off** and copy the connection string. The host
   name must not contain `-pooler`; the server refuses to start with one that does.
   Then edit the compute of the project and set its largest size to **0.25 CU**. A larger
   compute uses up the monthly hours faster.
3. **Secret of the bots.** Create it on your computer, and keep a copy in a password
   manager:

   ```sh
   node -p "crypto.randomBytes(32).toString('base64url')"
   ```

4. **Service.** Create a Railway project from the GitHub repository. In the settings of the
   service, generate a public domain and set:

   | Setting              | Value                             |
   | -------------------- | --------------------------------- |
   | Branch               | `main`, with **Wait for CI** on   |
   | Region               | EU West (Amsterdam)               |
   | Custom start command | `node packages/host/dist/main.js` |
   | Healthcheck          | HTTP, path `/health`              |
   | Serverless           | On                                |
   | Draining time        | 60 seconds                        |

   The build needs no setting: Railway installs the packages and runs the `build` script.
   Without npm in the start command, `SIGTERM` reaches the process that has to handle it.
5. **Variables.** Add the [variables below](#variables) with your own domain in `PUBLIC_URL`,
   and these two secrets, which belong nowhere else:

   | Variable       | Value                             |
   | -------------- | --------------------------------- |
   | `DATABASE_URL` | The connection string from step 2 |
   | `BOT_SECRET`   | The text from step 3              |

   Railway sets `PORT` by itself.
6. **First start.** Deploy. The log of the service should show `Listening`, `Ready` and
   `Started the bots`. `https://<service>.up.railway.app/health` answers with status 200.
7. **Client addresses.** Run this on your computer:

   ```sh
   npm run check:address -- https://<service>.up.railway.app
   ```

   It must end with `Clients cannot choose their address.`, and the address that it prints
   must be the public one of your computer. See [below](#client-addresses) if not.
8. **Page.** Open the address, start with a demo account and wait for the first trades.

## Variables

A test loads this block, so that it always fits the server and the bots.

```dotenv
HOST=0.0.0.0
PUBLIC_URL=https://tickforge-production.up.railway.app
CLIENT_IP_HEADER=X-Real-IP
DATABASE_IDLE_MS=60000
LOCK_TIMEOUT_MS=300000
SEASON_LENGTH_MINUTES=10080
SEASON_MAX_COMMANDS=50000
DEMO_CASH=100000000
BOT_ACTIVITY=0.5
BOT_MAX_COMMANDS_PER_SECOND=8
STREAM_BOOK_INTERVAL_MS=250
STREAM_MAX_CONNECTIONS=200
STREAM_MAX_CONNECTIONS_PER_IP=20
RATE_LIMIT_REQUESTS_PER_IP=600
RATE_LIMIT_REQUESTS_PER_ACCOUNT=240
RATE_LIMIT_NEW_ACCOUNTS_PER_IP=10
```

| Variable | Reason |
| --- | --- |
| `PUBLIC_URL` | Lets the page connect to the stream, and is the address in links to the preview image |
| `DATABASE_IDLE_MS` | Closes the connection after a minute, before Neon suspends at five. An open connection would also keep the service awake. |
| `LOCK_TIMEOUT_MS` | A new version waits this long for the old one, which Railway stops only after the new one is healthy |
| `SEASON_MAX_COMMANDS` | Bounds the log, which every start reads and replays |
| `SEASON_LENGTH_MINUTES` | A new season every Monday, if the market is not busy enough to reach the limit above |
| `DEMO_CASH` | Balances that match the amounts the bots trade with |
| `BOT_ACTIVITY` | The market still moves every second, with about half the traffic |
| `STREAM_BOOK_INTERVAL_MS` | Fewer updates of the book and candles |
| `RATE_LIMIT_REQUESTS_PER_IP` | The bots share one address and together stay below 480 |
| `RATE_LIMIT_REQUESTS_PER_ACCOUNT` | One visitor cannot fill a season within minutes |

The values were chosen with a benchmark [on a laptop](benchmarks.md#small-instance), under
limits much tighter than those of Railway. Its results are not measurements of Railway:
memory, processor time and start times there have not been measured.

## Client addresses

Rate limits need the real address of a visitor. Railway
[documents](https://docs.railway.com/networking/public-networking/specs-and-limits)
`X-Real-IP` as the header with the address of the client, but does not say what happens if
a visitor sends that header. Step 7 therefore checks it: the script sends forged headers to
`/v1/client`, and compares the addresses that the server sees. On December 30, 2026 the live
demo passed, and saw the right address.

If the check fails, remove `CLIENT_IP_HEADER`. All visitors then share the allowance of
Railway's proxy, which is strict but cannot be tricked.

## Updates

Railway deploys a push to `main` after all GitHub Actions workflows have passed, and skips
it if one fails. Running the failed job again does not bring the skipped deployment back:
push another commit, or deploy the latest one from the dashboard. The new version has to answer `/health` within five minutes. Then Railway
sends `SIGTERM` to the old one, which cancels the orders of the bots, completes what it has
accepted and releases the lock. Until then, visitors of the new version see that the market
is waking up.

The draining time is the time between `SIGTERM` and the forced end. It is 0 by default,
which can cut this short. Confirmed orders are safe even then, and the bots cancel leftover
orders at the next start.

## Prices and limits

| [Railway](https://docs.railway.com/pricing/free-plan) | Trial | Free | Hobby |
| --- | --- | --- | --- |
| Price | $0, once for 30 days | $0 | $5 per month |
| Included usage | $5 once | $5 per month | $5 per month |
| Payment card | Not required | Not required | Required |
| Largest service | 1 GB, 2 vCPU | 0.5 GB, 1 vCPU | 48 GB, 48 vCPU |
| Choice of the region | Yes | No | Yes |

[Usage](https://docs.railway.com/pricing/plans) costs $10 per GB of memory and $20 per vCPU
for a whole month, and $0.05 per GB of outgoing traffic. A sleeping service uses no memory or
processor time.

| [Neon](https://neon.com/docs/introduction/plans), free plan | Limit for each project |
| --- | --- |
| Compute | 100 CU-hours per month, which is 400 hours at 0.25 CU |
| Storage | 1 GB |
| Outgoing traffic | 5 GB per month |

What this means in practice:

- **The first visit after a quiet period is slow.** Railway puts the service to sleep 5 to 10
  minutes after its last outgoing traffic. The next visit wakes it and takes a few seconds.
  According to Railway, that first request may also fail with status 502; reloading helps.
- **Pages keep the service awake only while they are used.** After ten minutes without input,
  or one in the background, a page disconnects, so that a forgotten tab uses up nothing.
- **The service stops when the credit is used up:** on the free plan until the next month,
  and at the end of the trial until you choose a plan and deploy again.
- **After the trial, the free plan does not let you choose the region.** Another region than
  Amsterdam means a longer way to the database.
- **A program can keep the market busy** by claiming to be a viewer. If that happens, set
  `BOT_ACTIVITY` lower or stop the service.

## Operation

- **Usage:** Railway shows it on the usage page of the workspace, Neon on the page of the
  project.
- **Logs** are JSON lines without tokens, addresses of visitors or connection strings.
- **A new secret for the bots** creates new accounts for them. The old ones stay behind,
  so change it only if it has leaked.
- **A new password for the database:** reset it in Neon, change `DATABASE_URL` and deploy.
