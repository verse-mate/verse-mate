import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";
import { sql } from "database";
import { Elysia } from "elysia";
import type { EventMessage } from "posthog-node";
import { contractApp } from "../contract/contract-app";
import shared from "../shared/shared.plugin";

const { posthog } = shared.decorator;
const { db } = shared.store;

const pause = (seconds: number) =>
  sql`SELECT pg_sleep(${seconds}::float8)`.execute(db.getOrCreateConnection());

const app = new Elysia()
  .use(contractApp())
  .get("/test-only/broken", () => {
    throw new Error("broken on purpose");
  })
  .get("/test-only/queries/:count", async ({ params }) => {
    for (let i = 0; i < Number(params.count); i += 1) await pause(0.01);
    return "done";
  })
  .get("/test-only/pause/:ms", async ({ params }) => {
    await pause(Number(params.ms) / 1_000);
    return "done";
  });

let sent: EventMessage[];
let configured: boolean;
let capture: ReturnType<typeof spyOn>;
let initialized: ReturnType<typeof spyOn>;

const ask = async (path: string, init?: RequestInit) => {
  const answer = await app.handle(new Request(`http://localhost${path}`, init));
  await Bun.sleep(20);
  return answer;
};

const crawl = () => new Request("http://localhost/crawled-address");

const records = () =>
  sent
    .filter(({ event }) => event === "api_request")
    .map(({ properties }) => properties ?? {});

const HOUR_MS = 3_600_000;
const poolSize = Number(process.env.PG_POOL_MAX) || 10;

beforeAll(async () => {
  await db.getOrCreateConnection().selectFrom("books").execute();
});

beforeEach(() => {
  sent = [];
  configured = true;
  initialized = spyOn(posthog, "isInitialized").mockImplementation(
    () => configured,
  );
  capture = spyOn(posthog, "capture").mockImplementation((event) => {
    sent.push(event);
  });
});

afterEach(() => {
  initialized.mockRestore();
  capture.mockRestore();
});

describe("every request leaves one record", () => {
  it("of a chapter: the route's pattern, the status and the database's share", async () => {
    expect((await ask("/bible/book/43/3?versionKey=NASB1995")).status).toBe(
      200,
    );
    const [record, ...others] = records();
    expect(others).toEqual([]);
    expect(record).toMatchObject({
      route: "/bible/book/:bookId/:chapterNumber",
      method: "GET",
      status: 200,
      reserved: false,
      surface: "server",
      release: "dev",
      $process_person_profile: false,
    });
    expect(record.db_queries).toBeGreaterThanOrEqual(1);
    expect(record.duration_ms).toBeGreaterThan(0);
  });

  it("with the time queries run one after another inside the total", async () => {
    await ask("/test-only/queries/3");
    const [record] = records();
    expect(record.db_queries).toBe(3);
    expect(record.db_ms).toBeGreaterThanOrEqual(28);
    expect(record.db_ms).toBeLessThanOrEqual(record.duration_ms);
  });

  it("of a refused body and of a broken route", async () => {
    await ask("/auth/login", {
      method: "POST",
      body: "{}",
      headers: { "content-type": "application/json" },
    });
    await ask("/test-only/broken");
    expect(records()).toMatchObject([
      { route: "/auth/login", method: "POST", status: 422 },
      { route: "/test-only/broken", status: 500 },
    ]);
  });

  it("counting only its own queries when several run at once", async () => {
    await Promise.all([
      ask("/test-only/queries/1"),
      ask("/test-only/queries/4"),
      ask("/test-only/queries/2"),
    ]);
    expect(
      records()
        .map(({ db_queries }) => db_queries)
        .sort(),
    ).toEqual([1, 2, 4]);
  });

  it("with the time it waited for a connection, apart from its queries", async () => {
    const holders = Array.from({ length: poolSize }, () =>
      ask("/test-only/pause/500"),
    );
    await Bun.sleep(100);
    await ask("/test-only/queries/1");
    await Promise.all(holders);
    const waited = records().find(({ route }) => /queries/.test(route));
    const held = records().filter(({ route }) => /pause/.test(route));
    expect(waited?.db_wait_ms).toBeGreaterThan(250);
    expect(waited?.db_ms).toBeLessThan(200);
    expect(held).toHaveLength(poolSize);
    for (const { db_wait_ms } of held) expect(db_wait_ms).toBeLessThan(250);
  });
});

describe("a request turned away before any route", () => {
  it("is recorded too", async () => {
    const answer = await ask("/bible/books", {
      headers: { "user-agent": "GPTBot" },
    });
    expect(answer.status).toBe(403);
    expect(records()).toMatchObject([{ route: "unmatched", status: 403 }]);
  });
});

describe("a record names nobody", () => {
  it("nor an address no route answers", async () => {
    await ask("/wp-login/secret-path");
    expect(records()).toMatchObject([{ route: "unmatched", status: 404 }]);
    expect(JSON.stringify(sent)).not.toContain("secret-path");
  });

  it("nor an invitation's code or a searched word", async () => {
    await ask("/plan-groups/invitations/SECRETCODE");
    await ask("/bible/search?q=secretword&versionKey=NASB1995");
    expect(records().map(({ route }) => route)).toEqual([
      "/plan-groups/invitations/:code",
      "/bible/search",
    ]);
    expect(JSON.stringify(sent)).not.toMatch(/SECRETCODE|secretword/);
  });
});

describe("no record", () => {
  it("of a health check or a preflight", async () => {
    expect((await ask("/health")).status).toBe(200);
    expect((await ask("/health/all")).status).toBe(200);
    await ask("/bible/books", {
      method: "OPTIONS",
      headers: {
        origin: "https://app.versemate.org",
        "access-control-request-method": "GET",
      },
    });
    expect(records()).toEqual([]);
  });

  it("and no log line without an analytics key", async () => {
    configured = false;
    capture.mockRestore();
    const warned = spyOn(console, "warn");
    expect((await ask("/test-only/queries/1")).status).toBe(200);
    expect(warned).not.toHaveBeenCalled();
    warned.mockRestore();
  });
});

describe("recording never harms the answer", () => {
  it("when analytics throws", async () => {
    capture.mockImplementation(() => {
      throw new Error("analytics is down");
    });
    const answer = await ask("/test-only/queries/1");
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe("done");
  });
});

describe("a crawler past the hour's allowance", () => {
  afterEach(() => setSystemTime());

  it("leaves out ordinary requests and still records the broken and the slow ones, marked", async () => {
    setSystemTime(Date.now() + HOUR_MS);
    for (let i = 0; i < 620; i += 1) await app.handle(crawl());
    await Bun.sleep(20);
    expect(records()).toHaveLength(600);
    await ask("/test-only/broken");
    await ask("/test-only/pause/1050");
    expect(records().slice(600)).toMatchObject([
      { status: 500, reserved: true },
      { status: 200, reserved: true },
    ]);
  });
});
