import { $ } from "bun";

const API = "http://127.0.0.1:24000";
const NETWORK = "http://127.0.0.1:24474";
const POSTGRES_URL = "postgresql://load:load@127.0.0.1:24432/load";
const NETWORK_LATENCY_MS = 1;
const STEP_SECONDS = 12;
const STEP_RATES = [5, 10, 20, 40, 80, 160];
const LIMIT_P95_MS = 1000;
const LIMIT_FAILED_SHARE = 0.01;

const compose = [
  "docker",
  "compose",
  "-p",
  "vm-load-test",
  "-f",
  `${import.meta.dir}/compose.yml`,
];
const repo = `${import.meta.dir}/../..`;

type Route = {
  name: string;
  weight: number;
  samples: number;
  cold?: boolean;
  path: () => string;
};

type Result = { route: string; ms: number; bytes: number; ok: boolean };

let seed = 1;

function repeatableRandom(): number {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
}

const pick = <T>(items: T[]): T =>
  items[Math.floor(repeatableRandom() * items.length)];

const percentile = (values: number[], share: number): number =>
  values.toSorted((a, b) => a - b)[
    Math.max(0, Math.ceil(values.length * share) - 1)
  ] ?? 0;

async function sql(query: string): Promise<string> {
  return $`${compose} exec -T postgres psql -U load -d load -At -F ${"\t"} -v ON_ERROR_STOP=1 -c ${query}`
    .quiet()
    .text();
}

async function lines(query: string): Promise<string[]> {
  return (await sql(query)).trim().split("\n");
}

async function waitFor(url: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await Bun.sleep(1000);
  }
  throw new Error(`${url} did not answer in 60 seconds`);
}

async function connectNetwork(): Promise<void> {
  await waitFor(`${NETWORK}/version`);
  await fetch(`${NETWORK}/proxies/postgres`, { method: "DELETE" });
  for (const [path, body] of [
    [
      "/proxies",
      { name: "postgres", listen: "0.0.0.0:5432", upstream: "postgres:5432" },
    ],
    [
      "/proxies/postgres/toxics",
      { type: "latency", attributes: { latency: NETWORK_LATENCY_MS } },
    ],
  ] as const) {
    const response = await fetch(`${NETWORK}${path}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(await response.text());
  }
}

async function startApi(): Promise<void> {
  await $`${compose} up -d --wait postgres network valkey`.quiet();
  await connectNetwork();
  await $`${compose} up -d api`.quiet();
  await waitFor(`${API}/health`);
}

async function build(): Promise<void> {
  await Promise.all([
    $`bun run build`.cwd(`${repo}/apps/backend`).quiet(),
    $`bun run build`.cwd(`${repo}/packages/database`).quiet(),
  ]);
  await $`${compose} build api`.quiet();
}

async function fill(file: string, variables: string[] = []): Promise<void> {
  await $`${compose} exec -T postgres psql -q -U load -d load ${variables} < ${Bun.file(`${import.meta.dir}/fill/${file}.sql`)}`;
}

async function createData(): Promise<void> {
  await $`${compose} up -d --wait postgres`
    .env({
      ...process.env,
      LOAD_TEST_CPU_QUOTA: "80000",
      LOAD_TEST_DATABASE_MEMORY: "4g",
      LOAD_TEST_DISK_READS: "1000000",
    })
    .quiet();
  const env = { ...process.env, POSTGRES_URL };
  const database = `${repo}/packages/database`;
  await $`bun run migrate:deploy`.cwd(database).env(env).quiet();
  await $`bun run db:seed`.cwd(database).env(env).quiet();
  await fill("prepare");
  const versions = await lines(
    "SELECT version_key FROM bible_versions WHERE version_key <> 'NASB1995'",
  );
  await Promise.all([
    ...versions.map((version) => fill("verses", ["-v", `version=${version}`])),
    ...["explanations", "bylines", "studies", "topics-and-events"].map((file) =>
      fill(file),
    ),
  ]);
  await sql("DROP SCHEMA fill CASCADE");
  await sql("CLUSTER verses USING idx_verses_version");
  await sql("VACUUM ANALYZE");
}

async function setup(): Promise<void> {
  await $`${compose} down -v`.quiet();
  await Promise.all([build(), createData()]);
  await startApi();
}

async function emptyDatabaseCache(): Promise<void> {
  await $`${compose} restart postgres`.quiet();
  await $`${compose} up -d --wait postgres`.quiet();
  await $`${compose} exec -T postgres sh -c ${"find /var/lib/postgresql/data/base -type f -exec dd if={} iflag=nocache count=0 status=none ';'"}`.quiet();
  await $`${compose} exec -T valkey valkey-cli FLUSHALL`.quiet();
  await waitFor(`${API}/bible/testaments`);
}

async function loadRoutes(): Promise<Route[]> {
  const chapters = await lines(
    "SELECT book_id || '/' || chapter_number FROM chapters ORDER BY chapter_id",
  );
  const events = await lines("SELECT slug FROM jesus_events ORDER BY slug");
  const topics = await lines("SELECT topic_id FROM topics ORDER BY slug");
  const languages = ["en-US", "es-MX", "pt-BR"];
  return [
    {
      name: "/jesus/events/:slug",
      weight: 196,
      samples: 60,
      path: () =>
        `/jesus/events/${pick(events)}?bible_version=NASB1995&lang=en`,
    },
    {
      name: "/topics/:id/explanation",
      weight: 196,
      samples: 60,
      path: () =>
        `/topics/${pick(topics)}/explanation?type=${pick(["summary", "byline", "detailed"])}&lang=en-US`,
    },
    {
      name: "/bible/book/explanation",
      weight: 62,
      samples: 60,
      path: () =>
        `/bible/book/explanation/${pick(chapters)}?explanationType=${pick(["summary", "byline", "detailed"])}&lang=${pick(languages)}`,
    },
    {
      name: "/bible/book/:book/:chapter",
      weight: 46,
      samples: 60,
      path: () =>
        `/bible/book/${pick(chapters)}?versionKey=${pick(["NASB1995", "KJV", "RVR09", "BLIV"])}`,
    },
    {
      name: "/bible/books",
      weight: 19,
      samples: 10,
      path: () => "/bible/books",
    },
    {
      name: "/bible/testaments",
      weight: 11,
      samples: 30,
      path: () => "/bible/testaments",
    },
    {
      name: "/bible/search",
      weight: 9,
      samples: 30,
      path: () =>
        `/bible/search?q=${pick(["love", "grace", "light", "bread", "king", "water"])}`,
    },
    {
      name: "/jesus/overview",
      weight: 4,
      samples: 30,
      path: () => "/jesus/overview",
    },
    {
      name: "/offline/manifest",
      weight: 3,
      samples: 3,
      cold: true,
      path: () => "/offline/manifest",
    },
    {
      name: "/offline/commentaries",
      weight: 2,
      samples: 3,
      cold: true,
      path: () => "/offline/commentaries/en-US",
    },
  ];
}

async function call(route: Route): Promise<Result> {
  const started = performance.now();
  try {
    const response = await fetch(API + route.path(), {
      signal: AbortSignal.timeout(30_000),
    });
    const { byteLength } = await response.arrayBuffer();
    return {
      route: route.name,
      ms: performance.now() - started,
      bytes: byteLength,
      ok: response.ok,
    };
  } catch {
    return {
      route: route.name,
      ms: performance.now() - started,
      bytes: 0,
      ok: false,
    };
  }
}

function summary(results: Result[]) {
  const times = results.map((r) => r.ms);
  return {
    requests: results.length,
    failed: results.filter((r) => !r.ok).length,
    p50_ms: Math.round(percentile(times, 0.5)),
    p95_ms: Math.round(percentile(times, 0.95)),
  };
}

async function measure(route: Route, samples: number) {
  await sql("SELECT pg_stat_statements_reset()");
  const results: Result[] = [];
  for (let n = 0; n < samples; n++) results.push(await call(route));
  const [queries, databaseMs] = (
    await sql(
      "SELECT coalesce(sum(calls), 0), coalesce(sum(total_exec_time), 0) FROM pg_stat_statements WHERE query NOT LIKE '%pg_stat_statements%'",
    )
  )
    .split("\t")
    .map(Number);
  return { route: route.name, results, queries, databaseMs };
}

async function measureRoutes(): Promise<void> {
  const routes = await loadRoutes();
  const coldRoutes = routes.filter((route) => route.cold);
  const measured = [];
  for (const route of routes.filter((route) => !route.cold)) {
    measured.push(await measure(route, route.samples));
  }
  for (
    let round = 0;
    round < Math.max(...coldRoutes.map((r) => r.samples));
    round++
  ) {
    await emptyDatabaseCache();
    for (const route of coldRoutes) measured.push(await measure(route, 1));
  }
  const perRequest = (total: number, requests: number) =>
    Math.round((total / requests) * 10) / 10;
  console.table(
    Object.entries(Object.groupBy(measured, (m) => m.route)).map(
      ([route, rounds = []]) => {
        const results = rounds.flatMap((r) => r.results);
        const total = (value: (r: (typeof rounds)[number]) => number) =>
          rounds.reduce((sum, r) => sum + value(r), 0);
        return {
          route,
          ...summary(results),
          queries: perRequest(
            total((r) => r.queries),
            results.length,
          ),
          database_ms: perRequest(
            total((r) => r.databaseMs),
            results.length,
          ),
          kb: Math.round(
            results.reduce((sum, r) => sum + r.bytes, 0) /
              results.length /
              1024,
          ),
        };
      },
    ),
  );
}

async function cpuUse(): Promise<string> {
  const names = ["vm-load-test-api-1", "vm-load-test-postgres-1"];
  const text = await $`docker stats --no-stream --format {{.CPUPerc}} ${names}`
    .quiet()
    .text();
  const share = Number(process.env.LOAD_TEST_CPU_QUOTA ?? 3500) / 10_000;
  return text
    .trim()
    .split("\n")
    .map((v) => `${Math.round(Number.parseFloat(v) / share)}%`)
    .join(" / ");
}

async function measureSteps(): Promise<void> {
  const routes = await loadRoutes();
  const deck = routes.flatMap((route) =>
    Array<Route>(route.weight).fill(route),
  );
  const steps = [];
  for (const rate of STEP_RATES) {
    const pending: Promise<Result>[] = [];
    const cpu = Bun.sleep(STEP_SECONDS * 400).then(cpuUse);
    const started = performance.now();
    for (let n = 0; n < rate * STEP_SECONDS; n++) {
      await Bun.sleep(
        Math.max(0, started + (n * 1000) / rate - performance.now()),
      );
      pending.push(call(pick(deck)));
    }
    const results = await Promise.all(pending);
    const step = summary(results);
    const worst = Object.entries(Object.groupBy(results, (r) => r.route))
      .map(([route, rows]) => ({
        route,
        p95: percentile(
          (rows ?? []).map((r) => r.ms),
          0.95,
        ),
      }))
      .toSorted((a, b) => b.p95 - a.p95)[0];
    steps.push({
      per_second: rate,
      ...step,
      "cpu api / database": await cpu,
      slowest: `${worst.route} ${Math.round(worst.p95)} ms`,
    });
    if (
      step.p95_ms > LIMIT_P95_MS ||
      step.failed / step.requests > LIMIT_FAILED_SHARE
    )
      break;
  }
  console.table(steps);
}

const commands = {
  setup,
  start: startApi,
  stop: async () => {
    await $`${compose} stop`.quiet();
  },
  rebuild: async () => {
    await build();
    await startApi();
  },
  routes: measureRoutes,
  steps: measureSteps,
  down: async () => {
    await $`${compose} down -v`;
  },
};

const command = commands[process.argv[2] as keyof typeof commands];
if (!command) {
  console.error(
    `usage: bun scripts/load-test/run.ts <${Object.keys(commands).join(" | ")}>`,
  );
  process.exit(1);
}
await command();
