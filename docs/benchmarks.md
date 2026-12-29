# Benchmarks

## Server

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

## Stream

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

## Small instance

`npm run bench:hosting` runs the production build, server and bots together, in a Windows
job object with hard limits: 512 MB of committed memory and 0.1 processors, 1.25% of the
eight logical ones. PostgreSQL runs on the same laptop without limits. Viewers subscribe to
everything that the web interface shows. Each row is one run of 60 seconds after 15 seconds
of warm-up, so small differences mean nothing.

| `BOT_ACTIVITY` | Book interval | Viewers | Commands/min | Processors | Server + bots | kB/min per viewer |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1   | 100 ms | 1   | 546 | 0.047 | 77 + 80 MB  | 135 |
| 0.5 | 500 ms | 1   | 305 | 0.032 | 78 + 69 MB  | 58 |
| 0.5 | 250 ms | 5   | 283 | 0.028 | 75 + 70 MB  | 50 |
| 0.5 | 250 ms | 50  | 290 | 0.032 | 79 + 69 MB  | 61 |
| 0.5 | 250 ms | 150 | 294 | 0.041 | 107 + 70 MB | 75 |

The row with five viewers uses the settings of the [deployment guide](deployment.md#variables),
which also cap the bots at 8 commands per second. None of this was measured on Railway. Peak committed memory was 243 to 275 MB in all runs. Each command sends
about 220 bytes to the database and 32 bytes back.

Starting with a log of realistic commands:

| Commands | Stored, with index | Read at startup | Replay | Process start until ready |
| -------: | -----------------: | --------------: | -----: | ------------------------: |
| 0        |                    |                 |        | 6.2 s |
| 5,026    | 241 B each         | 0.8 MB          | 0.6 s  | 6.0 s |
| 20,007   | 237 B each         | 3.3 MB          | 1.8 s  | 7.6 s |
| 50,000   | 236 to 238 B each  | 8.3 MB          | 3.6 to 4.2 s | 9.0 to 9.6 s |

## Matching engine

`npm run bench`, on the same laptop on battery power. Throughput is the median of
seven runs of 500,000 commands.

| Scenario                                       | Commands/s | Orders/s |    p50 |    p99 |
| ---------------------------------------------- | ---------: | -------: | -----: | -----: |
| Mixed flow, about 200 price levels             |  1,527,227 |  917,198 | 0.6 µs | 2.2 µs |
| Limit and cancel, tens of thousands of levels  |    300,047 |  149,998 | 3.5 µs | 7.7 µs |

Orders/s excludes cancels. Latency is per command and includes about 0.2 µs of
timer cost at 0.1 µs resolution.
