# Local load test

Runs the API and its database on this machine with production's limits, fills the
database with generated text in production's quantities, and measures it. It only talks to
`127.0.0.1`.

```bash
bun scripts/load-test/run.ts setup    # build, start, create the data (about 1 minute)
bun scripts/load-test/run.ts routes   # each route alone: time, queries, database time
bun scripts/load-test/run.ts steps    # all routes together, 5 to 160 requests per second
bun scripts/load-test/run.ts rebuild  # after a code change: same data, new API
bun scripts/load-test/run.ts down     # remove everything, data included
```

To judge a change: `routes` and `steps`, change the code, `rebuild`, then both again. The
sequence of requests is the same every time. `steps` stops at the first step whose p95
passes 1 second or where more than 1% of the requests fail.

`/offline/*` is measured with the database's caches emptied first, because in production
it is rarely asked for and reads from disk.

## What imitates production (read on 2026-12-31)

| | Production | Here |
|---|---|---|
| API | 1 shared vCPU, 1 GB, 5 connections | 0.35 of a core, 1 GB, 5 connections |
| Postgres 16 | 1 vCPU, 1 GB, 1.3 GB of data | 0.35 of a core, 700 MB, 1.1 GB of data |
| Disk | managed | 1000 reads per second |
| API to Postgres | private network | 1 ms added to each answer |

The processor share was set so `/bible/books`, which uses only processor, takes the same
time as in production. On another machine set `LOAD_TEST_CPU_QUOTA` (3500 is 0.35 of a
core), `LOAD_TEST_DISK` (the disk Docker stores its data on) and `LOAD_TEST_DISK_READS`.

The route shares in `run.ts` are the counts of the first two hours of recorded requests.

## Baseline (2026-12-31)

Three runs agree: 20 requests per second pass (p95 about 0.1 s), 40 do not (p95 1.1 to
1.5 s), with the API and the database both near their processor limit.

| Route alone | p50 | Queries |
|---|---|---|
| `/offline/commentaries` | 4.9 s | 6 |
| `/offline/manifest` | 3.0 s | 16 |
| `/bible/books` | 134 ms | 0 |
| `/jesus/events/:slug` | 31 ms | 25 |
| `/bible/book/explanation` | 7 ms (p95 133 ms) | 18 |

## Limits

- Use it to compare before and after, not to promise a number for production.
- Nobody is signed in, and the worker does not run.
- The generated text is stored smaller than the real one, so `/offline/commentaries`
  reads less from disk here.
