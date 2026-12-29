# Deployment on Render and Neon

One free web service on [Render](https://render.com/docs/free) runs the server, the web
interface and the bots. A free [Neon](https://neon.com/docs/introduction/plans) project
holds the database. [`render.yaml`](../render.yaml) contains all settings except two
secrets. The statements about both services are from their documentation in December 2026.

## Steps

1. **Repository.** Push this repository to GitHub and wait until the workflow `Checks` has
   passed.
2. **Database.** Create a Neon project in the region *AWS Europe (Frankfurt)*. Open
   *Connect*, switch **Connection pooling off** and copy the connection string. The host
   name must not contain `-pooler`; the server refuses to start with one that does.
   Then edit the compute of the project and set its largest size to **0.25 CU**. The free
   plan can scale up to 2 CU, which would use the monthly hours up to eight times as fast.
3. **Secret of the bots.** Create it on your computer, and keep a copy in a password
   manager:

   ```sh
   node -p "crypto.randomBytes(32).toString('base64url')"
   ```

4. **Service.** In the Render Dashboard choose *New > Blueprint*, select the repository and
   enter the two values that it asks for:

   | Variable       | Value                                   |
   | -------------- | --------------------------------------- |
   | `DATABASE_URL` | The connection string from step 2       |
   | `BOT_SECRET`   | The text from step 3                    |

5. **First start.** The log of the service should show `Listening`, `Ready` and
   `Started the bots`. `https://<service>.onrender.com/health` answers with status 200.
6. **Client addresses.** Run this on your computer:

   ```sh
   npm run check:address -- https://<service>.onrender.com
   ```

   It must end with `Clients cannot choose their address.` See [below](#client-addresses)
   if it does not.
7. **Page.** Open the address, start with a demo account and wait for the first trades.

Render sets `RENDER_EXTERNAL_URL`, from which the server takes the allowed origin and the
address of the preview image. With a domain of your own, also set
`PUBLIC_URL=https://your-domain.example`.

Later pushes to `main` are deployed after the checks have passed. The new version waits
until the old one has stopped and released the lock. Until then, up to two minutes,
visitors of the new version see that the market is waking up.

## Client addresses

Rate limits need the real address of a visitor. The documentation of Render does not say
in which header it arrives. What is known:

- All traffic to Render passes through Cloudflare, and Cloudflare documents that it sets
  `CF-Connecting-IP` to the address of the client.
- An article by Render recommends the first entry of `X-Forwarded-For`. Visitors can write
  that entry themselves, so this project does not use it.

`render.yaml` therefore uses `CF-Connecting-IP`. Because this is a conclusion and not a
documented promise, step 6 checks it: the script sends forged headers to `/v1/client`, and
compares the address that the server sees with the one that Cloudflare reports. If the
check fails, remove `CLIENT_IP_HEADER` in the settings of the service. All visitors then
share one allowance, which is strict but cannot be tricked.

## Chosen settings

Measured with `npm run bench:hosting`: the production build under hard limits of 512 MB and
0.1 processors, with five viewers. [Conditions](benchmarks.md#small-instance)

| Setting | Value | Reason |
| --- | ---: | --- |
| `BOT_ACTIVITY` | 0.5 | About 280 commands per minute. The market still moves every second, with half the traffic. |
| `SEASON_MAX_COMMANDS` | 50,000 | Three hours of watched trading. Bounds every start to 8.3 MB from the database and 3.6 s of replay. |
| `SEASON_LENGTH_MINUTES` | 10,080 | A new season every Monday, if the market is not busy enough to reach the limit above |
| `DATABASE_IDLE_MS` | 60,000 | Closes the connection before Neon does, which suspends after five minutes |
| `LOCK_TIMEOUT_MS` | 300,000 | Render stops the old version only after the new one is healthy |
| `STREAM_BOOK_INTERVAL_MS` | 250 | Fewer updates of the book and candles |
| `RATE_LIMIT_REQUESTS_PER_IP` | 600 | The bots together stay below 480 |
| `RATE_LIMIT_REQUESTS_PER_ACCOUNT` | 240 | One visitor cannot fill a season within minutes |

What this means for the monthly allowances:

| Allowance | Need | Margin |
| --- | --- | --- |
| Memory, 512 MB | Peak of 275 MB | 46% free |
| Processor, 0.1 | 0.03 while trading | 70% free |
| Neon storage, 1 GB | 12 MB for a full season, and up to twice that during a change | More than 95% free |
| Neon compute, 100 hours at 1 CU | 0.25 CU while somebody trades, and 5 minutes after | 400 hours, or 13 per day |
| Neon traffic, 5 GB | At most 8.3 MB for each start | 600 starts with a full log, or 20 per day |
| Render traffic, 5 GB | Per hour 3.7 MB to the database and 3 MB for every viewer, and about 0.3 MB for each first visit | 390 hours with 3 viewers all the time, or 13 per day |
| Render instance, 750 hours | One service | Enough for a whole month |

## Limits of the free plans

- **The first visit after a quiet time is slow.** Render stops a service that received
  nothing for 15 minutes, and needs about a minute to start it again. It shows a loading
  page of its own during that time.
- **Pages keep the service awake only while they are used.** A visible page sends a small
  request every five minutes. After ten minutes without input it disconnects, so that a
  forgotten tab uses up nothing.
- **Traffic is the limit that a popular market reaches first.** Without a payment method,
  Render suspends free services for the rest of the month once the traffic is used up. With
  one, it charges for more. Neon suspends the project until the next month.
- **A program can keep the market busy** by claiming to be a viewer. If that happens, set
  `BOT_ACTIVITY` lower or suspend the service.
- **Render may restart a free service at any time.** Confirmed orders are safe, and pages
  reconnect by themselves.
- The processor of the laptop is not that of Render. Expect starts to take longer there.

## Operation

- **Usage:** Render shows traffic and hours under *Billing*, Neon on the page of the project.
- **Logs** are JSON lines without tokens, addresses of visitors or connection strings.
- **A new secret for the bots** creates new accounts for them. The old ones stay behind,
  so change it only if it has leaked.
- **A new password for the database:** reset it in Neon, change `DATABASE_URL` and deploy.
