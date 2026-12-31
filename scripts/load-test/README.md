# Local load test

Runs the API and its database on this machine with production's limits, fills the
database with generated text in production's quantities, and measures it. It only talks to
`127.0.0.1`.

```bash
bun scripts/load-test/run.ts setup    # build, start, create the data (about 1 minute)
bun scripts/load-test/run.ts routes   # each route alone: time, queries, database time
bun scripts/load-test/run.ts steps    # all routes together, 5 to 160 requests per second
bun scripts/load-test/run.ts rebuild  # after a code change: same data, new API
bun scripts/load-test/run.ts stop     # keep the data; `start` brings it back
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

## Results (2026-12-31)

"Before" is the API as it was when this test was written, "after" has one lookup for all
the verses an explanation quotes, one count for all Bible versions in the manifest, the
books answer kept in memory, and the offline downloads loading their data once.

| | Before | After |
|---|---|---|
| Highest step that passes | 20 per second | 40 per second (p95 0.3 s) |
| `/offline/manifest` | 3.0 s | 0.12 s |
| `/bible/books` | 134 ms | 3 ms |
| `/bible/book/explanation`, p95 | 133 ms | 20 ms |
| `/bible/book/explanation`, queries | 18 | 3.4 |
| `/offline/commentaries` | 4.9 s | 4.5 s |

`/offline/commentaries` is almost all disk reads of the texts.

## Limits

- Use it to compare before and after, not to promise a number for production.
- Nobody is signed in, and the worker does not run.
- The generated text is stored smaller than the real one, so `/offline/commentaries`
  reads less from disk here.
