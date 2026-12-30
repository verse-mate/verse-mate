import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import { jwt } from "@elysiajs/jwt";
import { db as Database } from "database";
import { Elysia } from "elysia";

import cacheConstants from "../shared/cache.constants";
import redisClient from "../shared/redis-client";
import { NOTETAKER_TOKEN, NOTETAKER_URL } from "./coach-notetaker";
import { isolateTable } from "./coach-test-tables";
import coachPlugin from "./coach.plugin";
import { CoachService } from "./coach.service";

// The coach portal's notetaker routes against a stand-in notetaker gateway:
// each leader sees only their own meetings and classes, and disconnects only
// their own Zoom account. An admin who is not a leader has classes of their
// own and uses the same routes; anyone else is refused.

const conn = Database.getOrCreateConnection();
isolateTable("coach_admins");

const ADMIN = "nt-portal-admin@example.test";
const OUTSIDER = "nt-portal-outsider@example.test";
const LEADER_A = "nt-portal-a";
const LEADER_B = "nt-portal-b";
// Connected from the portal with a Zoom account on another address (D32).
const LEADER_C = "nt-portal-c";
const C_ZOOM = "c-zoom@elsewhere.test";
const EMAIL = (slug: string) => `${slug}@example.test`;
const FEED_TOKEN = "nt-portal-token";

const app = new Elysia().use(coachPlugin);
const store = app.store as unknown as { coachService: unknown };
const realService = store.coachService;
const tokens = new Map<string, string>();
const ids = new Map<string, string>();
const classIds = new Map<string, string>();
const disconnectBodies: unknown[] = [];
const meetingCalls: Array<{ path: string; body: Record<string, any> }> = [];
let gateway: ReturnType<typeof Bun.serve> | null = null;
let gatewayDown = false;

async function account(email: string) {
  const id = (
    await conn
      .insertInto("user")
      .values({ email, firstName: "N", lastName: "T", emailVerified: true })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  const signer = new Elysia().use(
    jwt({
      name: "jwt",
      secret: process.env.AUTH_ACCESS_TOKEN_SECRET as string,
    }),
  );
  const token = await signer.decorator.jwt.sign({ sub: id });
  await redisClient.set(cacheConstants.accessToken(id), [token], "5m");
  await redisClient.delete(`rate-limit:coach:${id}`);
  tokens.set(email, token);
  ids.set(email, id);
  return id;
}

async function call(
  as: string,
  method: string,
  path: string,
  body?: unknown,
  authorization = `Bearer ${tokens.get(as)}`,
) {
  const res = await app.handle(
    new Request(`http://localhost/coach/${path}`, {
      method,
      headers: {
        authorization,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
  const text = await res.text();
  return {
    status: res.status,
    body: text ? (JSON.parse(text) as Record<string, any>) : null,
  };
}

const meeting = (id: string, host: string) => ({
  meeting_id: id,
  topic: `Study ${id}`,
  join_url: `https://zoom.us/j/${id}?pwd=x`,
  host_email: host,
  class_date: "2026-12-03",
  start_time: "19:00",
  time_zone: "America/Chicago",
  recurrence: "weekly",
  invited: false,
});

async function clear() {
  await conn
    .deleteFrom("coach_classes")
    .where("coach_id", "in", [LEADER_A, LEADER_B, LEADER_C])
    .execute();
  await conn
    .deleteFrom("coach_classes")
    .where(
      "user_id",
      "in",
      conn
        .selectFrom("user")
        .select("id")
        .where("email", "in", [ADMIN, OUTSIDER]) as never,
    )
    .execute();
  await conn
    .deleteFrom("coach_leaders")
    .where("slug", "in", [LEADER_A, LEADER_B, LEADER_C])
    .execute();
  await conn
    .deleteFrom("user")
    .where("email", "in", [
      ADMIN,
      OUTSIDER,
      EMAIL(LEADER_A),
      EMAIL(LEADER_B),
      EMAIL(LEADER_C),
    ])
    .execute();
}

beforeAll(async () => {
  await clear();
  gateway = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      if (gatewayDown) return new Response("down", { status: 503 });
      if (req.headers.get("authorization") !== `Bearer ${FEED_TOKEN}`)
        return new Response("no", { status: 401 });
      const path = new URL(req.url).pathname;
      if (path === "/versemate/zoom")
        return Response.json({
          connections: [
            { email: EMAIL(LEADER_A), name: "A", can_manage: true },
            { email: EMAIL(LEADER_B), name: "B", can_manage: false },
            { email: ADMIN, name: "Admin", can_manage: true },
            {
              email: C_ZOOM,
              name: "C",
              can_manage: true,
              vm_user: ids.get(EMAIL(LEADER_C)),
            },
          ],
          meetings: [
            meeting("111", EMAIL(LEADER_A)),
            meeting("222", EMAIL(LEADER_B)),
            meeting("333", ADMIN),
            {
              ...meeting("444", C_ZOOM),
              host_vm_user: ids.get(EMAIL(LEADER_C)),
            },
          ],
        });
      if (path === "/versemate/activity")
        return Response.json({
          classes: Object.fromEntries(
            [...classIds.values()].map((id) => [
              id,
              {
                next: "2026-12-04T01:00+00:00",
                recent: [
                  {
                    start: "2026-11-27T01:00:00+00:00",
                    status: "failed",
                    reason: "not_admitted",
                    updated_at: "2026-11-27T01:40:00+00:00",
                    bot_state: "waiting_room",
                  },
                ],
              },
            ]),
          ),
        });
      if (path === "/versemate/disconnect") {
        const body = (await req.json()) as { emails: string[] };
        disconnectBodies.push(body);
        return Response.json({ disconnected: body.emails.slice(0, 1) });
      }
      if (path === "/versemate/classes-changed")
        return new Response(null, { status: 202 });
      if (path.startsWith("/versemate/meetings")) {
        // The gateway's class-meeting routes (notetaker D31), in short.
        const body = (await req.json()) as Record<string, any>;
        meetingCalls.push({ path, body });
        const emails: string[] = body.emails ?? [];
        if (emails.includes(EMAIL(LEADER_B)))
          return Response.json(
            { detail: "reconnect_required" },
            { status: 403 },
          );
        if (path !== "/versemate/meetings/delete" && !body.start_time)
          return Response.json(
            { detail: "the class needs a start time" },
            { status: 400 },
          );
        if (path === "/versemate/meetings/delete")
          return Response.json({ deleted: true });
        const id = body.meeting_id ?? "999";
        return Response.json({
          meeting: {
            meeting_id: id,
            topic: body.topic,
            join_url: `https://zoom.us/j/${id}?pwd=made`,
            class_date: body.class_date,
            start_time: body.start_time,
            time_zone: body.time_zone,
            recurrence: body.recurrence,
          },
        });
      }
      return new Response("?", { status: 404 });
    },
  });
  process.env[NOTETAKER_URL] = `http://127.0.0.1:${gateway.port}`;
  process.env[NOTETAKER_TOKEN] = FEED_TOKEN;
  await conn
    .insertInto("coach_leaders")
    .values([
      { slug: LEADER_A, email: EMAIL(LEADER_A), name: "Nia Ash" },
      { slug: LEADER_B, email: EMAIL(LEADER_B), name: "Noah Beech" },
      { slug: LEADER_C, email: EMAIL(LEADER_C), name: "Cora Cedar" },
    ])
    .execute();
  await account(EMAIL(LEADER_A));
  await account(EMAIL(LEADER_B));
  await account(EMAIL(LEADER_C));
  await account(ADMIN);
  await account(OUTSIDER);
  await conn.insertInto("coach_admins").values({ email: ADMIN }).execute();
  store.coachService = new CoachService(Database);
  for (const [slug, link] of [
    [LEADER_A, "https://zoom.us/j/111?pwd=x"],
    [LEADER_B, "https://zoom.us/j/222?pwd=x"],
  ] as const) {
    const created = await (store.coachService as CoachService).addClass(
      ids.get(EMAIL(slug)) as string,
      {
        name: `Class of ${slug}`,
        classDate: "2026-12-03",
        recurrence: "weekly",
        zoomLink: link,
        startTime: "19:00",
        timeZone: "America/Chicago",
        notetaker: true,
      },
    );
    classIds.set(slug, created?.id as string);
  }
});

afterAll(async () => {
  store.coachService = realService;
  delete process.env[NOTETAKER_URL];
  delete process.env[NOTETAKER_TOKEN];
  gateway?.stop(true);
  for (const email of tokens.keys()) {
    const id = ids.get(email) as string;
    await redisClient.set(cacheConstants.accessToken(id), [], "1s");
    await redisClient.delete(`rate-limit:coach:${id}`);
  }
  await clear();
});

describe("a leader manages the notetaker from the portal", () => {
  it("is offered a connect link that returns to the portal", async () => {
    const status = await call(EMAIL(LEADER_A), "GET", "notetaker/status");
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({
      known: true,
      connected: true,
      zoomEmail: EMAIL(LEADER_A),
    });
    // The link names the account, signed with the shared token (D32).
    const link = new URL(status.body?.portalConnectUrl);
    expect(`${link.origin}${link.pathname}`).toBe(
      "https://notetaker.thorsp.net/zoom/install",
    );
    expect(link.searchParams.get("from")).toBe("portal");
    expect(link.searchParams.get("dev")).toBeNull();
    const [user, exp, mac] = (link.searchParams.get("vm") ?? "").split(".");
    expect(user).toBe(ids.get(EMAIL(LEADER_A)) as string);
    expect(mac).toBe(
      createHmac("sha256", FEED_TOKEN)
        .update(`vm:${user}.${exp}`)
        .digest("hex")
        .slice(0, 32),
    );
  });

  it("sees only their own Zoom meetings, each marked with their class that records it", async () => {
    const { status, body } = await call(
      EMAIL(LEADER_A),
      "GET",
      "notetaker/meetings",
    );
    expect(status).toBe(200);
    expect(body?.available).toBe(true);
    expect(
      body?.meetings.map((m: { meetingId: string }) => m.meetingId),
    ).toEqual(["111"]);
    expect(body?.meetings[0].classId).toBe(classIds.get(LEADER_A));
  });

  it("sees what the bot did for their own classes only, without internal detail", async () => {
    const { status, body } = await call(
      EMAIL(LEADER_A),
      "GET",
      "notetaker/activity",
    );
    expect(status).toBe(200);
    expect(Object.keys(body?.classes ?? {})).toEqual([
      classIds.get(LEADER_A) as string,
    ]);
    expect(body?.classes[classIds.get(LEADER_A) as string]).toEqual({
      next: "2026-12-04T01:00+00:00",
      recent: [
        {
          start: "2026-11-27T01:00:00+00:00",
          status: "failed",
          reason: "not_admitted",
          updatedAt: "2026-11-27T01:40:00+00:00",
        },
      ],
    });
  });

  it("disconnects only the Zoom account on their own address", async () => {
    const { status, body } = await call(
      EMAIL(LEADER_A),
      "POST",
      "notetaker/disconnect",
    );
    expect(status).toBe(200);
    expect(body).toEqual({ available: true, disconnected: true });
    expect(disconnectBodies).toEqual([
      { emails: [EMAIL(LEADER_A)], user_id: ids.get(EMAIL(LEADER_A)) },
    ]);
  });

  it("an admin sees every class's activity; a leader cannot use the admin route", async () => {
    const all = await call(ADMIN, "GET", "admin/notetaker/activity");
    expect(all.status).toBe(200);
    expect(Object.keys(all.body?.classes ?? {}).sort()).toEqual(
      [...classIds.values()].sort(),
    );
    expect(
      (await call(EMAIL(LEADER_A), "GET", "admin/notetaker/activity")).status,
    ).toBe(403);
  });

  it("reads a class's date back as saved on a server east of UTC", async () => {
    const tz = process.env.TZ;
    process.env.TZ = "Europe/Bucharest"; // CI runs in UTC, where the old read-back was right by luck
    try {
      const { body } = await call(EMAIL(LEADER_A), "GET", "classes");
      expect(
        body?.classes.find(
          (c: { id: string }) => c.id === classIds.get(LEADER_A),
        )?.classDate,
      ).toBe("2026-12-03");
    } finally {
      if (tz === undefined) Reflect.deleteProperty(process.env, "TZ");
      else process.env.TZ = tz;
    }
  });

  it("says the notetaker is unavailable instead of failing when it does not answer", async () => {
    gatewayDown = true;
    try {
      expect(
        (await call(EMAIL(LEADER_A), "GET", "notetaker/activity")).body,
      ).toEqual({ available: false, classes: {} });
      expect(
        (await call(EMAIL(LEADER_A), "GET", "notetaker/meetings")).body,
      ).toEqual({ available: false, meetings: [] });
      expect(
        (await call(EMAIL(LEADER_A), "POST", "notetaker/disconnect")).body,
      ).toEqual({ available: false, disconnected: false });
    } finally {
      gatewayDown = false;
    }
  });
});

describe("an admin who is not a leader uses the notetaker as a leader would", () => {
  const ownClass = {
    name: "Admin's own study",
    classDate: "2026-12-03",
    recurrence: "weekly",
    zoomLink: "https://zoom.us/j/333?pwd=x",
    startTime: "19:00",
    timeZone: "America/Chicago",
    notetaker: true,
  };

  it("adds a class of their own and lists only theirs", async () => {
    const added = await call(ADMIN, "POST", "classes", ownClass);
    expect(added.status).toBe(200);
    classIds.set("admin", added.body?.class.id);
    const { status, body } = await call(ADMIN, "GET", "classes");
    expect(status).toBe(200);
    expect(body?.classes.map((c: { id: string }) => c.id)).toEqual([
      classIds.get("admin"),
    ]);
    // A leader's own list does not pick it up.
    expect(
      (await call(EMAIL(LEADER_A), "GET", "classes")).body?.classes.map(
        (c: { id: string }) => c.id,
      ),
    ).toEqual([classIds.get(LEADER_A)]);
  });

  it("sees their own Zoom connection and meetings, marked with their class", async () => {
    expect((await call(ADMIN, "GET", "notetaker/status")).body).toMatchObject({
      known: true,
      connected: true,
      zoomEmail: ADMIN,
    });
    const { body } = await call(ADMIN, "GET", "notetaker/meetings");
    expect(
      body?.meetings.map((m: { meetingId: string; classId: string }) => [
        m.meetingId,
        m.classId,
      ]),
    ).toEqual([["333", classIds.get("admin")]]);
    expect(
      Object.keys(
        (await call(ADMIN, "GET", "notetaker/activity")).body?.classes ?? {},
      ),
    ).toEqual([classIds.get("admin") as string]);
  });

  it("their class reaches the notetaker under their name and address", async () => {
    const { status, body } = await call(
      ADMIN,
      "GET",
      "notetaker/classes",
      undefined,
      `Bearer ${FEED_TOKEN}`,
    );
    expect(status).toBe(200);
    expect(
      body?.classes.find((c: { id: string }) => c.id === classIds.get("admin"))
        ?.leader,
    ).toEqual({ id: null, name: "N T", email: ADMIN });
  });

  it("edits and removes only their own classes", async () => {
    const edited = await call(
      ADMIN,
      "PUT",
      `classes/${classIds.get("admin")}`,
      {
        ...ownClass,
        name: "Renamed",
      },
    );
    expect(edited.status).toBe(200);
    expect(edited.body?.class.name).toBe("Renamed");
    expect(
      (await call(ADMIN, "PUT", `classes/${classIds.get(LEADER_A)}`, ownClass))
        .status,
    ).toBe(404);
    expect(
      (await call(ADMIN, "DELETE", `classes/${classIds.get(LEADER_A)}`)).status,
    ).toBe(404);
  });

  it("disconnects only the Zoom account on their own address", async () => {
    disconnectBodies.length = 0;
    const { body } = await call(ADMIN, "POST", "notetaker/disconnect");
    expect(body).toEqual({ available: true, disconnected: true });
    expect(disconnectBodies).toEqual([
      { emails: [ADMIN], user_id: ids.get(ADMIN) },
    ]);
  });

  it("a signed-in user who is neither leader nor admin is refused", async () => {
    for (const [method, path] of [
      ["GET", "classes"],
      ["GET", "notetaker/status"],
      ["GET", "notetaker/meetings"],
      ["GET", "notetaker/activity"],
      ["POST", "notetaker/disconnect"],
    ] as const)
      expect((await call(OUTSIDER, method, path)).status).toBe(403);
    expect((await call(OUTSIDER, "POST", "classes", ownClass)).status).toBe(
      403,
    );
  });
});

describe("a leader manages their class's Zoom meeting from Class Setup (notetaker D31)", () => {
  const cls = {
    name: "Zoom-made study",
    classDate: "2027-01-07",
    recurrence: "weekly",
    zoomLink: "",
    startTime: "19:00",
    timeZone: "America/Chicago",
    notetaker: true,
  };
  const leaderClasses = async (who: string) =>
    (await call(who, "GET", "classes")).body?.classes as Array<{
      id: string;
      name: string;
      zoomLink: string;
      startTime: string;
    }>;

  it("says whether the connection lets Class Setup manage meetings", async () => {
    expect(
      (await call(EMAIL(LEADER_A), "GET", "notetaker/status")).body
        ?.canManageMeetings,
    ).toBe(true);
    expect(
      (await call(EMAIL(LEADER_B), "GET", "notetaker/status")).body,
    ).toMatchObject({ connected: true, canManageMeetings: false });
  });

  it("creates the meeting in the leader's Zoom and saves the class with its link", async () => {
    meetingCalls.length = 0;
    const r = await call(EMAIL(LEADER_A), "POST", "classes", {
      ...cls,
      createZoomMeeting: true,
    });
    expect(r.status).toBe(200);
    expect(r.body?.class.zoomLink).toBe("https://zoom.us/j/999?pwd=made");
    expect(meetingCalls).toEqual([
      {
        path: "/versemate/meetings",
        body: {
          emails: [EMAIL(LEADER_A)],
          user_id: ids.get(EMAIL(LEADER_A)),
          topic: "Zoom-made study",
          class_date: "2027-01-07",
          start_time: "19:00",
          time_zone: "America/Chicago",
          recurrence: "weekly",
        },
      },
    ]);
    classIds.set("zoom-made", r.body?.class.id);
  });

  it("saves nothing when the meeting can't be made", async () => {
    const before = (await leaderClasses(EMAIL(LEADER_B))).length;
    const r = await call(EMAIL(LEADER_B), "POST", "classes", {
      ...cls,
      createZoomMeeting: true,
    });
    expect(r.status).toBe(409);
    expect(r.body?.details).toEqual({ code: "reconnect_required" });
    expect(r.body?.message).toContain("Reconnect your Zoom account");
    expect((await leaderClasses(EMAIL(LEADER_B))).length).toBe(before);
    const noTime = await call(EMAIL(LEADER_A), "POST", "classes", {
      ...cls,
      startTime: "",
      timeZone: "",
      createZoomMeeting: true,
    });
    expect(noTime.status).toBe(400);
    gatewayDown = true;
    try {
      const down = await call(EMAIL(LEADER_A), "POST", "classes", {
        ...cls,
        createZoomMeeting: true,
      });
      expect(down.status).toBe(409);
      expect(down.body?.details).toEqual({ code: "unavailable" });
    } finally {
      gatewayDown = false;
    }
    expect(
      (await leaderClasses(EMAIL(LEADER_A))).filter(
        (c) => c.name === "Zoom-made study",
      ).length,
    ).toBe(1);
  });

  it("reschedules the meeting with the class, only when asked", async () => {
    const id = classIds.get("zoom-made") as string;
    const zoomLink = "https://zoom.us/j/999?pwd=made";
    meetingCalls.length = 0;
    const quiet = await call(EMAIL(LEADER_A), "PUT", `classes/${id}`, {
      ...cls,
      zoomLink,
      startTime: "19:30",
    });
    expect(quiet.status).toBe(200);
    expect(meetingCalls).toEqual([]);
    const synced = await call(EMAIL(LEADER_A), "PUT", `classes/${id}`, {
      ...cls,
      zoomLink,
      startTime: "20:00",
      syncZoom: true,
    });
    expect(synced.status).toBe(200);
    expect(synced.body?.class.startTime).toBe("20:00");
    expect(meetingCalls[0]).toMatchObject({
      path: "/versemate/meetings/update",
      body: { meeting_id: "999", start_time: "20:00" },
    });
    gatewayDown = true;
    try {
      const down = await call(EMAIL(LEADER_A), "PUT", `classes/${id}`, {
        ...cls,
        zoomLink,
        startTime: "21:00",
        syncZoom: true,
      });
      expect(down.status).toBe(409);
    } finally {
      gatewayDown = false;
    }
    expect(
      (await leaderClasses(EMAIL(LEADER_A))).find((c) => c.id === id)
        ?.startTime,
    ).toBe("20:00");
  });

  it("deletes the meeting with the class when asked; never another leader's class", async () => {
    const id = classIds.get("zoom-made") as string;
    meetingCalls.length = 0;
    expect(
      (
        await call(
          EMAIL(LEADER_B),
          "DELETE",
          `classes/${id}?deleteZoomMeeting=true`,
        )
      ).status,
    ).toBe(404);
    expect(meetingCalls).toEqual([]);
    const r = await call(
      EMAIL(LEADER_A),
      "DELETE",
      `classes/${id}?deleteZoomMeeting=true`,
    );
    expect(r.status).toBe(200);
    expect(meetingCalls).toEqual([
      {
        path: "/versemate/meetings/delete",
        body: {
          emails: [EMAIL(LEADER_A)],
          user_id: ids.get(EMAIL(LEADER_A)),
          meeting_id: "999",
        },
      },
    ]);
    expect(
      (await leaderClasses(EMAIL(LEADER_A))).some((c) => c.id === id),
    ).toBe(false);
    classIds.delete("zoom-made");
  });
});

describe("a Zoom account connected from the portal is the account's, whatever its address (notetaker D32)", () => {
  it("counts as connected, with only its meetings, and disconnects by account", async () => {
    const status = await call(EMAIL(LEADER_C), "GET", "notetaker/status");
    expect(status.body).toMatchObject({
      connected: true,
      zoomEmail: C_ZOOM,
      canManageMeetings: true,
    });
    const meetings = await call(EMAIL(LEADER_C), "GET", "notetaker/meetings");
    expect(
      meetings.body?.meetings.map((m: { meetingId: string }) => m.meetingId),
    ).toEqual(["444"]);
    expect(meetings.body?.meetings[0]).not.toHaveProperty("hostVmUser");
    disconnectBodies.length = 0;
    await call(EMAIL(LEADER_C), "POST", "notetaker/disconnect");
    expect(disconnectBodies).toEqual([
      { emails: [EMAIL(LEADER_C)], user_id: ids.get(EMAIL(LEADER_C)) },
    ]);
  });

  it("opens the Zoom app's development version for the listed accounts only", async () => {
    process.env.NOTETAKER_DEV_CONNECT_EMAILS = ` ${EMAIL(LEADER_C).toUpperCase()} , someone@else.test`;
    try {
      const url = (who: string) =>
        call(who, "GET", "notetaker/status").then(
          (r) => new URL(r.body?.portalConnectUrl).searchParams,
        );
      expect((await url(EMAIL(LEADER_C))).get("dev")).toBe("1");
      expect((await url(EMAIL(LEADER_A))).get("dev")).toBeNull();
    } finally {
      Reflect.deleteProperty(process.env, "NOTETAKER_DEV_CONNECT_EMAILS");
    }
  });
});
