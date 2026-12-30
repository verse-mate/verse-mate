import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { faker } from "@faker-js/faker";
import { sql } from "kysely";
import { contractApp } from "../contract/contract-app";
import { FEATURE_FLAGS } from "../feature-flags/feature-flags.registry";
import { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import { pinFlag, setFlag } from "../feature-flags/feature-flags.test-helpers";
import shared from "../shared/shared.plugin";
import { addDays } from "./plan-schedule";

const app = contractApp();
const conn = shared.store.db.getOrCreateConnection();
const PASSWORD = "PlanReader1234";
const DEVOTIONAL = 0;
let created: string[] = [];

const today = () => new Date().toISOString().slice(0, 10);

afterEach(async () => {
  if (created.length === 0) return;
  const runs = conn
    .selectFrom("user_reading_plans")
    .select("subscription_id")
    .where("user_id", "in", created);
  await conn
    .deleteFrom("user_reading_plan_progress")
    .where("subscription_id", "in", runs)
    .execute();
  await conn
    .deleteFrom("user_reading_days")
    .where("user_id", "in", created)
    .execute();
  await conn
    .deleteFrom("user_reading_plans")
    .where("user_id", "in", created)
    .execute();
  await conn.deleteFrom("user").where("id", "in", created).execute();
  created = [];
});

async function reader(options: { pinned?: boolean } = {}) {
  const email = `plans-${faker.string.uuid()}@example.test`;
  const { id } = await conn
    .insertInto("user")
    .values({
      email,
      firstName: "P",
      lastName: "R",
      emailVerified: true,
      password: await Bun.password.hash(PASSWORD, {
        algorithm: "bcrypt",
        cost: 4,
      }),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  created.push(id);
  if (options.pinned !== false)
    await pinFlag(conn, FEATURE_FLAGS.READING_PLANS, id);
  const response = await app.handle(
    new Request("http://localhost/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: PASSWORD }),
    }),
  );
  const { accessToken } = (await response.json()) as { accessToken: string };
  if (!accessToken) throw new Error("login failed");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.handle(
      new Request(`http://localhost/reading-plans${path}`, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as any };
  };
  return { id, call, accessToken };
}

type Reader = Awaited<ReturnType<typeof reader>>;

const start = (r: Reader, slug: string, on = today()) =>
  r.call("POST", "/me", { slug, today: on });

const tick = (
  r: Reader,
  run: string,
  day: number,
  position: number,
  completed = true,
) =>
  r.call("PUT", `/me/${run}/progress`, {
    day_number: day,
    position,
    completed,
    today: today(),
  });

async function positions(slug: string, day: number) {
  const rows = await conn
    .selectFrom("reading_plan_segments")
    .innerJoin(
      "reading_plans",
      "reading_plans.plan_id",
      "reading_plan_segments.plan_id",
    )
    .select("reading_plan_segments.position")
    .where("reading_plans.slug", "=", slug)
    .where("reading_plan_segments.day_number", "=", day)
    .orderBy("reading_plan_segments.position")
    .execute();
  return [DEVOTIONAL, ...rows.map((row) => row.position)];
}

async function completeDay(r: Reader, run: string, slug: string, day: number) {
  let last: Awaited<ReturnType<typeof tick>> | undefined;
  for (const position of await positions(slug, day))
    last = await tick(r, run, day, position);
  return last;
}

const readingDays = (userId: string) =>
  conn
    .selectFrom("user_reading_days")
    .select(["day_number"])
    .select((eb) =>
      eb
        .fn<string>("to_char", [eb.ref("reading_date"), eb.val("YYYY-MM-DD")])
        .as("date"),
    )
    .where("user_id", "=", userId)
    .execute();

const badge = async (r: Reader, kind: string) =>
  (await r.call("GET", `/me/badges?today=${today()}`)).body.badges.find(
    (b: { kind: string }) => b.kind === kind,
  );

describe("starting a plan", () => {
  it("dates day 1 today, lists the run, and earns Plan Started level 1", async () => {
    const r = await reader();
    const { status, body } = await start(r, "gospels-in-30-days");
    expect(status).toBe(200);
    expect(body.run.start_date).toBe(today());
    expect(body.run.days[29].date).toBe(addDays(today(), 29));
    expect(body.badges_earned).toEqual([{ kind: "plan_started", level: 1 }]);
    const mine = await r.call("GET", `/me?today=${today()}`);
    expect(mine.body.active.map((run: { slug: string }) => run.slug)).toEqual([
      "gospels-in-30-days",
    ]);
  });

  it("refuses a second run of the same plan with the run already open", async () => {
    const r = await reader();
    const first = await start(r, "gospels-in-30-days");
    const second = await start(r, "gospels-in-30-days");
    expect(second.status).toBe(409);
    expect(second.body.details.subscription_id).toBe(
      first.body.run.subscription_id,
    );
  });

  it("runs two different plans side by side and earns level 3 on the third start", async () => {
    const r = await reader();
    await start(r, "bible-in-a-year");
    const second = await start(r, "psalms-in-30-days");
    expect(second.body.badges_earned).toEqual([]);
    const third = await start(r, "hope");
    expect(third.body.badges_earned).toEqual([
      { kind: "plan_started", level: 3 },
    ]);
    const mine = await r.call("GET", `/me?today=${today()}`);
    expect(mine.body.active).toHaveLength(3);
  });

  it("refuses a device date two days off and records nothing", async () => {
    const r = await reader();
    const refused = await start(r, "hope", addDays(today(), 2));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("DATE_OUT_OF_RANGE");
    const listed = await r.call("GET", `/me?today=${addDays(today(), 3)}`);
    expect(listed.status).toBe(400);
    expect(listed.body.error).toBe("DATE_OUT_OF_RANGE");
    const mine = await r.call("GET", `/me?today=${today()}`);
    expect(mine.body.active).toEqual([]);
  });

  it("answers 404 for another reader's run", async () => {
    const owner = await reader();
    const other = await reader();
    const { body } = await start(owner, "hope");
    const id = body.run.subscription_id;
    expect((await other.call("GET", `/me/${id}?today=${today()}`)).status).toBe(
      404,
    );
    expect((await tick(other, id, 1, 1)).status).toBe(404);
    expect(
      (await other.call("POST", `/me/${id}/catch-up`, { today: today() }))
        .status,
    ).toBe(404);
    expect(
      (await other.call("DELETE", `/me/${id}?today=${today()}`)).status,
    ).toBe(404);
    const kept = await owner.call("GET", `/me/${id}?today=${today()}`);
    expect(kept.status).toBe(200);
    expect(kept.body.status).toBe("active");
  });

  it("accepts a device date one day either side of the server's and refuses two days back", async () => {
    const r = await reader();
    const behind = await start(r, "hope", addDays(today(), -1));
    expect(behind.status).toBe(200);
    expect(behind.body.run.start_date).toBe(addDays(today(), -1));
    const ahead = await start(r, "forgiveness", addDays(today(), 1));
    expect(ahead.status).toBe(200);
    expect(ahead.body.run.start_date).toBe(addDays(today(), 1));
    const refused = await start(r, "advent", addDays(today(), -2));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("DATE_OUT_OF_RANGE");
  });

  it("lists active plans by the last reading, most recent first, then the newest start", async () => {
    const r = await reader();
    const runs: Record<string, string> = {};
    for (const slug of ["hope", "forgiveness", "advent"])
      runs[slug] = (await start(r, slug)).body.run.subscription_id;
    const order = async () =>
      (await r.call("GET", `/me?today=${today()}`)).body.active.map(
        (run: { slug: string }) => run.slug,
      );
    expect(await order()).toEqual(["advent", "forgiveness", "hope"]);
    await tick(r, runs.forgiveness, 1, 1);
    expect(await order()).toEqual(["forgiveness", "advent", "hope"]);
    await tick(r, runs.hope, 1, 1);
    expect(await order()).toEqual(["hope", "forgiveness", "advent"]);
  });
});

describe("ticking a plan's segments", () => {
  it("completes the day on its last segment and counts a reading day, and unticking removes it", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    const [first, ...rest] = await positions("hope", 3);
    const partial = await tick(r, run, 3, first);
    expect(partial.body.day_completed).toBe(false);
    let last = partial;
    for (const position of rest) last = await tick(r, run, 3, position);
    expect(last.body).toMatchObject({
      day_complete: true,
      day_completed: true,
      plan_completed: false,
    });
    expect(await readingDays(r.id)).toEqual([{ day_number: 3, date: today() }]);
    const undone = await tick(r, run, 3, first, false);
    expect(undone.body.day_complete).toBe(false);
    expect(await readingDays(r.id)).toEqual([]);
  });

  it("keeps a reading day from an earlier date and the best streak when that day is unticked", async () => {
    const r = await reader();
    const run = (await start(r, "proverbs-in-31-days")).body.run
      .subscription_id;
    await completeDay(r, run, "proverbs-in-31-days", 1);
    await conn
      .updateTable("user_reading_days")
      .set({ reading_date: addDays(today(), -1) })
      .where("user_id", "=", r.id)
      .execute();
    const before = (await r.call("GET", `/me/streak?today=${today()}`)).body;
    await tick(r, run, 1, 1, false);
    expect(await readingDays(r.id)).toEqual([
      { day_number: 1, date: addDays(today(), -1) },
    ]);
    const after = (await r.call("GET", `/me/streak?today=${today()}`)).body;
    expect(after).toMatchObject({ current: before.current, best: before.best });
    expect(after.best).toBe(1);
  });

  it("answers a repeated tick with the same state and records one reading day", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    const done = await completeDay(r, run, "hope", 1);
    const last = (await positions("hope", 1)).at(-1) as number;
    const again = await tick(r, run, 1, last);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      ticked: done?.body.ticked,
      day_complete: true,
      day_completed: false,
      plan_completed: false,
      badges_earned: [],
    });
    expect(await readingDays(r.id)).toEqual([{ day_number: 1, date: today() }]);
  });

  it("keeps today as a reading day when one of two days completed today is unticked", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    await completeDay(r, run, "hope", 1);
    await completeDay(r, run, "hope", 2);
    await tick(r, run, 1, 1, false);
    expect(await readingDays(r.id)).toEqual([{ day_number: 2, date: today() }]);
    const streak = (await r.call("GET", `/me/streak?today=${today()}`)).body;
    expect(streak.current).toBe(1);
  });

  it("refuses a segment the day does not have", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    expect((await tick(r, run, 1, 99)).status).toBe(400);
    expect((await tick(r, run, 8, 1)).status).toBe(400);
  });

  it("ticks a missed day late without moving its date", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    await conn
      .updateTable("user_reading_plans")
      .set({ start_date: addDays(today(), -2) })
      .where("subscription_id", "=", run)
      .execute();
    const behind = (await r.call("GET", `/me/${run}?today=${today()}`)).body;
    expect(behind.schedule).toEqual({ kind: "behind", count: 2 });
    await completeDay(r, run, "hope", 1);
    const after = (await r.call("GET", `/me/${run}?today=${today()}`)).body;
    expect(after.schedule).toEqual({ kind: "behind", count: 1 });
    expect(after.days[0].date).toBe(addDays(today(), -2));
    expect(
      after.missed_days.map((d: { day_number: number }) => d.day_number),
    ).toEqual([2]);
  });
});

describe("Catch Me Up", () => {
  it("is refused when no day is missed", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    const refused = await r.call("POST", `/me/${run}/catch-up`, {
      today: today(),
    });
    expect(refused.status).toBe(409);
  });

  it("moves the start so the last unbroken completed day is yesterday", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    await completeDay(r, run, "hope", 1);
    await conn
      .updateTable("user_reading_plans")
      .set({ start_date: addDays(today(), -4) })
      .where("subscription_id", "=", run)
      .execute();
    const { status, body } = await r.call("POST", `/me/${run}/catch-up`, {
      today: today(),
    });
    expect(status).toBe(200);
    expect(body.days[0].date).toBe(addDays(today(), -1));
    expect(body.day_due).toBe(2);
    expect(body.schedule).toEqual({ kind: "on_track" });
  });
});

describe("finishing, restarting and stopping", () => {
  async function finish(r: Reader, slug: string) {
    const run = (await start(r, slug)).body.run.subscription_id;
    let last: Awaited<ReturnType<typeof tick>> | undefined;
    for (let day = 1; day <= 5; day++)
      last = await completeDay(r, run, slug, day);
    return { run, last };
  }

  it("completes the plan on its last day, lists it under Completed and makes it read-only", async () => {
    const r = await reader();
    const { run, last } = await finish(r, "forgiveness");
    expect(last?.body).toMatchObject({
      day_completed: true,
      plan_completed: true,
      badges_earned: [{ kind: "plan_completed", level: 1 }],
    });
    const mine = (await r.call("GET", `/me?today=${today()}`)).body;
    expect(mine.active).toEqual([]);
    expect(mine.completed).toHaveLength(1);
    expect(mine.completed[0].completed_at.slice(0, 10)).toBe(today());
    expect((await tick(r, run, 1, 1, false)).status).toBe(409);
    expect(
      (await r.call("POST", `/me/${run}/catch-up`, { today: today() })).status,
    ).toBe(409);
    expect((await r.call("DELETE", `/me/${run}?today=${today()}`)).status).toBe(
      409,
    );
    const read = await r.call("GET", `/me/${run}?today=${today()}`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      status: "completed",
      completed_days: 5,
      progress_percent: 100,
      schedule: null,
      missed_days: [],
    });
  });

  it("starts a finished plan again from day 1 and counts both completions", async () => {
    const r = await reader();
    await finish(r, "forgiveness");
    const again = await start(r, "forgiveness");
    expect(again.status).toBe(200);
    expect(again.body.run.completed_days).toBe(0);
    for (let day = 1; day <= 5; day++)
      await completeDay(r, again.body.run.subscription_id, "forgiveness", day);
    const mine = (await r.call("GET", `/me?today=${today()}`)).body;
    expect(mine.completed).toHaveLength(2);
    expect(await badge(r, "plan_completed")).toMatchObject({ count: 2 });
    expect(await badge(r, "plan_started")).toMatchObject({ count: 2 });
  });

  it("answers RUN_STOPPED to reading, ticking, catching up or stopping a stopped run", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    await r.call("DELETE", `/me/${run}?today=${today()}`);
    const answers = [
      await r.call("GET", `/me/${run}?today=${today()}`),
      await tick(r, run, 1, 1),
      await r.call("POST", `/me/${run}/catch-up`, { today: today() }),
      await r.call("DELETE", `/me/${run}?today=${today()}`),
    ];
    expect(answers.map((a) => [a.status, a.body.error])).toEqual(
      Array(4).fill([404, "RUN_STOPPED"]),
    );
  });

  it("stamps reading, finishing and stopping on the database clock, whatever the server's time zone", async () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/Sao_Paulo";
    try {
      const r = await reader();
      const { run } = await finish(r, "forgiveness");
      const stopped = (await start(r, "hope")).body.run.subscription_id;
      await completeDay(r, stopped, "hope", 1);
      await r.call("DELETE", `/me/${stopped}?today=${today()}`);
      const drift = await sql<{
        subscription_id: string;
        stamp: string;
        seconds: number;
      }>`
        select subscription_id, stamp, abs(extract(epoch from (localtimestamp - value)))::float as seconds
        from user_reading_plans,
          lateral (values ('last_read_at', last_read_at), ('completed_at', completed_at), ('stopped_at', stopped_at)) as s(stamp, value)
        where user_id = ${r.id} and value is not null`.execute(conn);
      expect(
        drift.rows.map((row) => [row.subscription_id, row.stamp]).sort(),
      ).toEqual(
        [
          [run, "completed_at"],
          [run, "last_read_at"],
          [stopped, "last_read_at"],
          [stopped, "stopped_at"],
        ].sort(),
      );
      for (const row of drift.rows) expect(row.seconds).toBeLessThan(60);
    } finally {
      if (zone === undefined) Reflect.deleteProperty(process.env, "TZ");
      else process.env.TZ = zone;
    }
  });

  it("stops a plan, keeping the Plan Started badge and the reading days", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    await completeDay(r, run, "hope", 1);
    const stopped = await r.call("DELETE", `/me/${run}?today=${today()}`);
    expect(stopped.status).toBe(200);
    const mine = (await r.call("GET", `/me?today=${today()}`)).body;
    expect(mine.active).toEqual([]);
    expect(mine.streak.current).toBe(1);
    expect(await badge(r, "plan_started")).toMatchObject({
      count: 1,
      level: 1,
    });
    expect(await readingDays(r.id)).toHaveLength(1);
    const again = await start(r, "hope");
    expect(
      again.body.run.days.every(
        (d: { ticked: number[] }) => d.ticked.length === 0,
      ),
    ).toBe(true);
  });
});

describe("a plan with a devotional", () => {
  const slug = `devotional-${faker.string.uuid()}`;

  beforeAll(async () => {
    const { plan_id } = await conn
      .insertInto("reading_plans")
      .values({
        slug,
        title: "Devotional fixture",
        description: "A plan whose first day carries a devotional",
        duration_days: 2,
        cover_style: "ink",
        publisher_name: "Fixture",
      })
      .returning("plan_id")
      .executeTakeFirstOrThrow();
    await conn
      .insertInto("reading_plan_days")
      .values([
        {
          plan_id,
          day_number: 1,
          title: "Day one",
          devotional_text: "Think on this.",
          devotional_credit: "A writer",
        },
        { plan_id, day_number: 2, title: "Day two" },
      ])
      .execute();
    await conn
      .insertInto("reading_plan_segments")
      .values(
        [1, 2].map((day_number) => ({
          plan_id,
          day_number,
          position: 1,
          book_id: 43,
          chapter_start: day_number,
          chapter_end: day_number,
        })),
      )
      .execute();
  });

  afterAll(async () => {
    await conn.deleteFrom("reading_plans").where("slug", "=", slug).execute();
  });

  it("lists the devotional as position 0 ahead of the passages", async () => {
    const response = await app.handle(
      new Request(`http://localhost/reading-plans/plans/${slug}`),
    );
    const plan = (await response.json()) as any;
    expect(plan.days[0].devotional).toEqual({
      text: "Think on this.",
      credit: "A writer",
    });
    expect(
      plan.days[0].segments.map((s: { position: number; kind: string }) => [
        s.position,
        s.kind,
      ]),
    ).toEqual([
      [0, "devotional"],
      [1, "passage"],
    ]);
    expect(
      plan.days[1].segments.map((s: { position: number }) => s.position),
    ).toEqual([1]);
  });

  it("completes the day only once the devotional is ticked too", async () => {
    const r = await reader();
    const run = (await start(r, slug)).body.run.subscription_id;
    const passage = await tick(r, run, 1, 1);
    expect(passage.body).toMatchObject({ ticked: [1], day_complete: false });
    const devotional = await tick(r, run, 1, 0);
    expect(devotional.status).toBe(200);
    expect(devotional.body).toMatchObject({
      ticked: [0, 1],
      day_complete: true,
      day_completed: true,
    });
    const undone = await tick(r, run, 1, 0, false);
    expect(undone.body).toMatchObject({ ticked: [1], day_complete: false });
    expect(await readingDays(r.id)).toEqual([]);
    expect((await tick(r, run, 2, 0)).status).toBe(400);
  });
});

describe("badges", () => {
  it("shows the next level and how many more reach it", async () => {
    const r = await reader();
    for (const slug of ["hope", "forgiveness", "advent", "holy-week"])
      await start(r, slug);
    expect(await badge(r, "plan_started")).toEqual({
      kind: "plan_started",
      count: 4,
      level: 3,
      next_level: 5,
      remaining: 1,
    });
    expect(await badge(r, "plan_completed")).toEqual({
      kind: "plan_completed",
      count: 0,
      level: null,
      next_level: 1,
      remaining: 1,
    });
  });

  it("opens one run when the same plan is started twice at once", async () => {
    const r = await reader();
    const answers = await Promise.all([start(r, "hope"), start(r, "hope")]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    const won = answers.find((a) => a.status === 200);
    const lost = answers.find((a) => a.status === 409);
    expect(won?.body.badges_earned).toEqual([
      { kind: "plan_started", level: 1 },
    ]);
    expect(lost?.body.details.subscription_id).toBe(
      won?.body.run.subscription_id,
    );
    expect(await badge(r, "plan_started")).toMatchObject({ count: 1 });
  });

  it("reports Plan Started level 3 once when two starts cross it at once", async () => {
    const r = await reader();
    await start(r, "hope");
    await start(r, "forgiveness");
    const answers = await Promise.all([
      start(r, "advent"),
      start(r, "holy-week"),
    ]);
    expect(answers.flatMap((a) => a.body.badges_earned)).toEqual([
      { kind: "plan_started", level: 3 },
    ]);
  });

  it("reports Plan Completed level 3 once when two plans finish at once", async () => {
    const r = await reader();
    const { plan_id } = await conn
      .selectFrom("reading_plans")
      .select("plan_id")
      .where("slug", "=", "hope")
      .executeTakeFirstOrThrow();
    await conn
      .insertInto("user_reading_plans")
      .values(
        [1, 2].map(() => ({
          user_id: r.id,
          plan_id,
          start_date: today(),
          status: "completed",
          completed_at: new Date(),
        })),
      )
      .execute();
    const almostDone = async (slug: string) => {
      const run = (await start(r, slug)).body.run.subscription_id;
      const segments = await conn
        .selectFrom("reading_plan_segments")
        .innerJoin(
          "reading_plans",
          "reading_plans.plan_id",
          "reading_plan_segments.plan_id",
        )
        .select([
          "reading_plan_segments.day_number",
          "reading_plan_segments.position",
        ])
        .where("reading_plans.slug", "=", slug)
        .orderBy("reading_plan_segments.day_number")
        .orderBy("reading_plan_segments.position")
        .execute();
      const last = segments.pop() as (typeof segments)[number];
      await conn
        .insertInto("user_reading_plan_progress")
        .values(
          [
            ...segments,
            ...Array.from({ length: last.day_number }, (_, index) => ({
              day_number: index + 1,
              position: DEVOTIONAL,
            })),
          ].map((s) => ({ subscription_id: run, ...s })),
        )
        .execute();
      return () => tick(r, run, last.day_number, last.position);
    };
    const finishers = [
      await almostDone("forgiveness"),
      await almostDone("advent"),
    ];
    const answers = await Promise.all(finishers.map((finish) => finish()));
    expect(answers.map((a) => a.body.plan_completed)).toEqual([true, true]);
    expect(answers.flatMap((a) => a.body.badges_earned)).toEqual([
      { kind: "plan_completed", level: 3 },
    ]);
  });

  it("reports the highest level at 25 completions", async () => {
    const r = await reader();
    const { plan_id } = await conn
      .selectFrom("reading_plans")
      .select("plan_id")
      .where("slug", "=", "hope")
      .executeTakeFirstOrThrow();
    await conn
      .insertInto("user_reading_plans")
      .values(
        Array.from({ length: 25 }, () => ({
          user_id: r.id,
          plan_id,
          start_date: today(),
          status: "completed",
          completed_at: new Date(),
        })),
      )
      .execute();
    expect(await badge(r, "plan_completed")).toEqual({
      kind: "plan_completed",
      count: 25,
      level: 25,
      next_level: null,
      remaining: null,
    });
  });
});

describe("the signed-in routes", () => {
  it("answer 401 without a session", async () => {
    const response = await app.handle(
      new Request(`http://localhost/reading-plans/me?today=${today()}`),
    );
    expect(response.status).toBe(401);
  });
});

const deleteAccount = (r: Reader) =>
  app.handle(
    new Request("http://localhost/auth/account", {
      method: "DELETE",
      headers: {
        authorization: `Bearer ${r.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ password: PASSWORD }),
    }),
  );

async function untilAQueryWaitsOnALock() {
  for (let attempt = 0; attempt < 250; attempt++) {
    const { rows } = await sql<{ waiting: number }>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
    `.execute(conn);
    if (rows[0].waiting > 0) return;
    await Bun.sleep(20);
  }
  throw new Error("no query started waiting on a lock");
}

describe("deleting an account", () => {
  it("waits for a tick in flight and still removes every plan row", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = () => {};
    const held = new Promise<void>((resolve) => {
      holding = resolve;
    });
    const tickInFlight = conn.transaction().execute(async (trx) => {
      await trx
        .selectFrom("user_reading_plans")
        .select("subscription_id")
        .where("subscription_id", "=", run)
        .forUpdate()
        .execute();
      holding();
      await released;
      await trx
        .insertInto("user_reading_days")
        .values({
          user_id: r.id,
          reading_date: today(),
          subscription_id: run,
          day_number: 1,
        })
        .execute();
    });
    await held;
    const deletion = deleteAccount(r);
    await untilAQueryWaitsOnALock();
    release();
    await Promise.allSettled([tickInFlight]);
    expect((await deletion).status).toBe(200);
    const left = await conn
      .selectFrom("user_reading_days")
      .select("user_id")
      .where("user_id", "=", r.id)
      .execute();
    expect(left).toEqual([]);
  });

  it("succeeds for a reader following two plans with a streak and a badge, and leaves none of their plan rows", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    await start(r, "forgiveness");
    await completeDay(r, run, "hope", 1);
    expect((await deleteAccount(r)).status).toBe(200);
    const left = await Promise.all([
      conn
        .selectFrom("user_reading_plans")
        .select("subscription_id")
        .where("user_id", "=", r.id)
        .execute(),
      conn
        .selectFrom("user_reading_plan_progress")
        .select("subscription_id")
        .where("subscription_id", "=", run)
        .execute(),
      conn
        .selectFrom("user_reading_days")
        .select("user_id")
        .where("user_id", "=", r.id)
        .execute(),
    ]);
    expect(left).toEqual([[], [], []]);
  });
});

describe("the reading-plans flag", () => {
  const flags = new FeatureFlagsService(shared.store.db, shared.store.cache);
  const off = () =>
    setFlag(conn, flags, FEATURE_FLAGS.READING_PLANS, {
      enabled: false,
      rollout: 0,
    });
  beforeAll(off);
  afterEach(off);

  const unpin = (id: string) =>
    conn
      .deleteFrom("feature_flag_overrides")
      .where("user_id", "=", id)
      .execute();

  const runsOf = async (id: string) =>
    (
      await conn
        .selectFrom("user_reading_plans")
        .select("subscription_id")
        .where("user_id", "=", id)
        .execute()
    ).length;

  it("refuses a new run for an account the flag leaves off and creates none", async () => {
    const r = await reader({ pinned: false });
    const res = await start(r, "hope");
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("FEATURE_DISABLED");
    expect(await runsOf(r.id)).toBe(0);
  });

  it("refuses an account pinned off even with the switch on, and starts one that is unpinned", async () => {
    await setFlag(conn, flags, FEATURE_FLAGS.READING_PLANS, {
      enabled: true,
      rollout: 0,
    });
    const off = await reader({ pinned: false });
    await pinFlag(conn, FEATURE_FLAGS.READING_PLANS, off.id, false);
    expect((await start(off, "hope")).status).toBe(403);
    const unpinned = await reader({ pinned: false });
    expect((await start(unpinned, "hope")).status).toBe(200);
  });

  it("answers an account that already follows the plan with its run, flag off", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    await unpin(r.id);
    const again = await start(r, "hope");
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("PLAN_ALREADY_ACTIVE");
    expect(again.body.details.subscription_id).toBe(run);
    expect(await runsOf(r.id)).toBe(1);
  });

  it("lets an account unpinned after starting list, read, tick, catch up, see streak and badges, and stop", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    await conn
      .updateTable("user_reading_plans")
      .set({ start_date: addDays(today(), -4) })
      .where("subscription_id", "=", run)
      .execute();
    await unpin(r.id);
    expect(
      (await r.call("POST", `/me/${run}/catch-up`, { today: today() })).status,
    ).toBe(200);
    expect((await r.call("GET", `/me/streak?today=${today()}`)).status).toBe(
      200,
    );
    expect((await r.call("GET", `/me/badges?today=${today()}`)).status).toBe(
      200,
    );
    expect((await r.call("GET", `/me?today=${today()}`)).status).toBe(200);
    expect((await r.call("GET", `/me/${run}?today=${today()}`)).status).toBe(
      200,
    );
    const [position] = await positions("hope", 1);
    expect((await tick(r, run, 1, position)).status).toBe(200);
    expect((await r.call("DELETE", `/me/${run}?today=${today()}`)).status).toBe(
      200,
    );
  });

  it("refuses starting a finished plan again when unpinned and allows it when pinned", async () => {
    const r = await reader();
    const run = (await start(r, "forgiveness")).body.run.subscription_id;
    for (let day = 1; day <= 5; day++)
      await completeDay(r, run, "forgiveness", day);
    await unpin(r.id);
    expect((await start(r, "forgiveness")).status).toBe(403);
    expect(await runsOf(r.id)).toBe(1);
    await pinFlag(conn, FEATURE_FLAGS.READING_PLANS, r.id);
    expect((await start(r, "forgiveness")).status).toBe(200);
  });
});
