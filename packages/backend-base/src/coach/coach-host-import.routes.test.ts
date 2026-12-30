import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { jwt } from "@elysiajs/jwt";
import { db as Database } from "database";
import { Elysia } from "elysia";

import cacheConstants from "../shared/cache.constants";
import redisClient from "../shared/redis-client";
import { fixtureLeaderSummary, fixtureReport } from "./coach-fixture";
import { isolateTable } from "./coach-test-tables";
import coachPlugin from "./coach.plugin";

const conn = Database.getOrCreateConnection();
isolateTable("coach_admins");
isolateTable("coach_dataset_meta");

const ADMIN_EMAIL = "host-import-routes-admin@example.test";
const PLAIN_EMAIL = "host-import-routes-plain@example.test";
const LEADER = "host-import-routes-leader";
const LEADER_EMAIL = "host-import-routes-leader@example.test";
const MONTH = "2033-10";

const app = new Elysia().use(coachPlugin);
const tokens: Record<string, string> = {};
const userIds: string[] = [];

async function clear() {
  await conn
    .deleteFrom("coach_reports")
    .where("coach_id", "=", LEADER)
    .execute();
  await conn
    .deleteFrom("coach_monthly_leader_summaries")
    .where("coach_id", "=", LEADER)
    .execute();
  await conn
    .deleteFrom("coach_monthly_narratives")
    .where("month", "=", MONTH)
    .execute();
  await conn.deleteFrom("coach_leaders").where("slug", "=", LEADER).execute();
  await conn
    .deleteFrom("coach_admins")
    .where("email", "=", ADMIN_EMAIL)
    .execute();
  await conn
    .deleteFrom("user")
    .where("email", "in", [ADMIN_EMAIL, PLAIN_EMAIL, LEADER_EMAIL])
    .execute();
}

async function signIn(email: string) {
  const user = await conn
    .insertInto("user")
    .values({
      email,
      firstName: "Host",
      lastName: "Import",
      emailVerified: true,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  userIds.push(user.id);
  const signer = new Elysia().use(
    jwt({
      name: "jwt",
      secret: process.env.AUTH_ACCESS_TOKEN_SECRET as string,
    }),
  );
  const token = await signer.decorator.jwt.sign({ sub: user.id });
  await redisClient.set(cacheConstants.accessToken(user.id), [token], "5m");
  await redisClient.delete(`rate-limit:coach:${user.id}`);
  tokens[email] = token;
  return user.id;
}

beforeAll(async () => {
  await clear();
  const adminId = await signIn(ADMIN_EMAIL);
  await conn
    .insertInto("coach_admins")
    .values({ email: ADMIN_EMAIL, user_id: adminId as never })
    .execute();
  await signIn(PLAIN_EMAIL);
  await signIn(LEADER_EMAIL);
  await conn
    .insertInto("coach_leaders")
    .values({ slug: LEADER, email: LEADER_EMAIL, name: "Routes Leader" })
    .execute();
});

afterAll(async () => {
  for (const id of userIds) {
    await redisClient.set(cacheConstants.accessToken(id), [], "1s");
    await redisClient.delete(`rate-limit:coach:${id}`);
  }
  await clear();
});

async function post(body: unknown, email?: string) {
  const res = await app.handle(
    new Request("http://localhost/coach/admin/host-reports/import", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(email ? { authorization: `Bearer ${tokens[email]}` } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function storedIds() {
  const rows = await conn
    .selectFrom("coach_reports")
    .select("id")
    .where("coach_id", "=", LEADER)
    .orderBy("id")
    .execute();
  return rows.map((r) => r.id);
}

const entry = {
  slug: LEADER,
  reports: [fixtureReport("host-route-a", "2033-10-01", 72)],
  monthlySummaries: { [MONTH]: { ...fixtureLeaderSummary(), month: MONTH } },
};

describe("POST /coach/admin/host-reports/import", () => {
  it("a program admin imports a leader's entry and the leader opens the report by its id", async () => {
    const res = await post(entry, ADMIN_EMAIL);
    expect(res.status).toBe(200);
    expect(res.body.added).toEqual(["host-route-a"]);
    expect(res.body.months.added).toEqual([MONTH]);
    const opened = await app.handle(
      new Request("http://localhost/coach/reports/host-route-a", {
        headers: { authorization: `Bearer ${tokens[LEADER_EMAIL]}` },
      }),
    );
    expect(opened.status).toBe(200);
    expect((await opened.json()).report.id).toBe("host-route-a");
  });

  it("the same entry again changes nothing", async () => {
    const res = await post(entry, ADMIN_EMAIL);
    expect(res.status).toBe(200);
    expect(res.body.added).toEqual([]);
    expect(res.body.unchanged).toEqual(["host-route-a"]);
  });

  it("an admin imports the program narratives", async () => {
    const res = await post(
      { narratives: { [MONTH]: { executiveSummary: ["x"], trends: [] } } },
      ADMIN_EMAIL,
    );
    expect(res.status).toBe(200);
    expect(res.body.months.added).toEqual([MONTH]);
  });

  it("a leader the roster does not hold is named in a 200 answer", async () => {
    const res = await post({ slug: "nobody-here", reports: [] }, ADMIN_EMAIL);
    expect(res.status).toBe(200);
    expect(res.body.refusal).toBe("unknown-leader");
    expect(res.body.leader).toBe("nobody-here");
  });

  it("a body that is not one entry is refused with a validation error and writes nothing", async () => {
    for (const body of [{}, { slug: LEADER }, { narratives: "no" }]) {
      const res = await post(body, ADMIN_EMAIL);
      expect(res.status).toBe(422);
    }
    expect(await storedIds()).toEqual(["host-route-a"]);
  });

  it("a report list that is not a list is refused with the reason and writes nothing", async () => {
    const res = await post({ slug: LEADER, reports: "no" }, ADMIN_EMAIL);
    expect(res.status).toBe(200);
    expect(res.body.refusal).toContain("report-without-valid-id-or-date");
    expect(await storedIds()).toEqual(["host-route-a"]);
  });

  it("an admin asks whether a report opens: an imported one does, an unknown one does not", async () => {
    const get = async (id: string, email?: string) => {
      const res = await app.handle(
        new Request(
          `http://localhost/coach/admin/host-reports/${id}/live`,
          email
            ? { headers: { authorization: `Bearer ${tokens[email]}` } }
            : {},
        ),
      );
      return { status: res.status, body: await res.json() };
    };
    expect(await get("host-route-a", ADMIN_EMAIL)).toEqual({
      status: 200,
      body: { live: true, leader: LEADER },
    });
    expect(await get("host-route-none", ADMIN_EMAIL)).toEqual({
      status: 200,
      body: { live: false, leader: null },
    });
    expect((await get("host-route-a", PLAIN_EMAIL)).status).toBe(403);
    expect((await get("host-route-a")).status).toBe(401);
  });

  it("a signed-in user who is not a program admin is refused and writes nothing", async () => {
    const res = await post(
      {
        ...entry,
        reports: [fixtureReport("host-route-plain", "2033-10-08", 72)],
      },
      PLAIN_EMAIL,
    );
    expect(res.status).toBe(403);
    expect(await storedIds()).toEqual(["host-route-a"]);
  });

  it("a signed-out caller is refused", async () => {
    const res = await post(entry);
    expect(res.status).toBe(401);
  });
});
