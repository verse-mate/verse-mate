import { afterEach, describe, expect, it } from "bun:test";
import { faker } from "@faker-js/faker";
import { contractApp } from "../contract/contract-app";
import shared from "../shared/shared.plugin";
import { addDays } from "./plan-schedule";

const app = contractApp();
const conn = shared.store.db.getOrCreateConnection();
const PASSWORD = "PlanReader1234";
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

async function reader() {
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
  return rows.map((row) => row.position);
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

describe("deleting an account", () => {
  it("succeeds for a reader following two plans with a streak and a badge, and leaves none of their plan rows", async () => {
    const r = await reader();
    const run = (await start(r, "hope")).body.run.subscription_id;
    await start(r, "forgiveness");
    await completeDay(r, run, "hope", 1);
    const response = await app.handle(
      new Request("http://localhost/auth/account", {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${r.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ password: PASSWORD }),
      }),
    );
    expect(response.status).toBe(200);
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
