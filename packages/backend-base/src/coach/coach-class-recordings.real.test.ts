import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { jwt } from "@elysiajs/jwt";
import { db as Database } from "database";
import { Elysia } from "elysia";

import cacheConstants from "../shared/cache.constants";
import redisClient from "../shared/redis-client";
import type { RecordingStorage } from "./coach-class-recordings.service";
import { NOTETAKER_TOKEN } from "./coach-notetaker";
import { isolateTable } from "./coach-test-tables";
import coachPlugin from "./coach.plugin";
import { CoachService } from "./coach.service";

// Class recordings for students who missed a class (ThorSPB/notetaker D33):
// the notetaker uploads each class's video, and each class has a page anyone
// with its link can open without signing in. Object storage is a fake that
// records what it was asked.

const conn = Database.getOrCreateConnection();
isolateTable("coach_admins");

const ADMIN = "cr-admin@example.test";
const LEADER_A = "cr-leader-a";
const LEADER_B = "cr-leader-b";
const OUTSIDER = "cr-outsider@example.test";
const EMAIL = (slug: string) => `${slug}@example.test`;
const FEED = "cr-feed-token";
const APP = "https://app.versemate.test";

const app = new Elysia().use(coachPlugin);
const store = app.store as unknown as { coachService: unknown };
const realService = store.coachService;
const tokens = new Map<string, string>();
const ids = new Map<string, string>();
let classA = "";
let classB = "";
const prevAppUrl = process.env.APP_URL;

const storage = {
  uploads: [] as Array<{ key: string; contentLength?: number }>,
  deleted: [] as string[],
  failDelete: false,
};
const fakeStorage: RecordingStorage = {
  getGlobalObjectUploadUrl: async ({ key, contentLength }) => {
    storage.uploads.push({ key, contentLength });
    return `https://spaces.test/put/${key}`;
  },
  getGlobalObjectUrl: async ({ key }) => `https://spaces.test/get/${key}`,
  deleteObject: async (key) => {
    if (storage.failDelete) return false;
    storage.deleted.push(key);
    return true;
  },
};

async function account(email: string) {
  const id = (
    await conn
      .insertInto("user")
      .values({ email, firstName: "C", lastName: "R", emailVerified: true })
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
  as: string | null,
  method: string,
  path: string,
  body?: unknown,
  authorization?: string,
) {
  const headers: Record<string, string> = {};
  const auth = authorization ?? (as ? `Bearer ${tokens.get(as)}` : "");
  if (auth) headers.authorization = auth;
  if (body) headers["content-type"] = "application/json";
  const res = await app.handle(
    new Request(`http://localhost/coach/${path}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
  const text = await res.text();
  let parsed: Record<string, any> | null = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

const feed = (method: string, path: string, body?: unknown) =>
  call(null, method, path, body, `Bearer ${FEED}`);
const tokenOf = (url: string | null | undefined) =>
  (url ?? "").split("/class/")[1] ?? "";
const shareOf = async (classId: string) =>
  (
    await conn
      .selectFrom("coach_classes")
      .select("share_token")
      .where("id", "=", classId)
      .executeTakeFirstOrThrow()
  ).share_token;

async function clear() {
  await conn
    .deleteFrom("coach_classes")
    .where("coach_id", "in", [LEADER_A, LEADER_B])
    .execute();
  await conn
    .deleteFrom("coach_leaders")
    .where("slug", "in", [LEADER_A, LEADER_B])
    .execute();
  await conn
    .deleteFrom("user")
    .where("email", "in", [ADMIN, OUTSIDER, EMAIL(LEADER_A), EMAIL(LEADER_B)])
    .execute();
}

const CLASS = {
  name: "Thursday study",
  classDate: "2027-01-07",
  recurrence: "weekly" as const,
  zoomLink: "https://zoom.us/j/1?pwd=x",
  startTime: "19:00",
  timeZone: "America/Chicago",
  notetaker: true,
};

beforeAll(async () => {
  await clear();
  process.env.APP_URL = `${APP}/`;
  process.env[NOTETAKER_TOKEN] = FEED;
  await conn
    .insertInto("coach_leaders")
    .values([
      { slug: LEADER_A, email: EMAIL(LEADER_A), name: "Ada Ash" },
      { slug: LEADER_B, email: EMAIL(LEADER_B), name: "Ben Birch" },
    ])
    .execute();
  for (const e of [EMAIL(LEADER_A), EMAIL(LEADER_B), ADMIN, OUTSIDER])
    await account(e);
  await conn.insertInto("coach_admins").values({ email: ADMIN }).execute();
  const service = new CoachService(Database);
  service.notifyNotetaker = async () => {};
  service.recordingStorage = fakeStorage;
  store.coachService = service;
  classA =
    (await service.addClass(ids.get(EMAIL(LEADER_A)) as string, CLASS))?.id ??
    "";
  classB =
    (
      await service.addClass(ids.get(EMAIL(LEADER_B)) as string, {
        ...CLASS,
        name: "Saturday study",
      })
    )?.id ?? "";
});

afterAll(async () => {
  store.coachService = realService;
  if (prevAppUrl === undefined) Reflect.deleteProperty(process.env, "APP_URL");
  else process.env.APP_URL = prevAppUrl;
  Reflect.deleteProperty(process.env, NOTETAKER_TOKEN);
  for (const id of ids.values()) {
    await redisClient.set(cacheConstants.accessToken(id), [], "1s");
    await redisClient.delete(`rate-limit:coach:${id}`);
  }
  await clear();
});

describe("class recordings (ThorSPB/notetaker D33)", () => {
  it("gives every class its own page link, which the notetaker's feed carries", async () => {
    const mine = (await call(EMAIL(LEADER_A), "GET", "classes")).body
      ?.classes[0];
    expect(mine.shareUrl).toMatch(
      /^https:\/\/app\.versemate\.test\/class\/[a-f0-9]{32}$/,
    );
    expect(tokenOf(mine.shareUrl)).not.toBe(await shareOf(classB));
    const fed = (await feed("GET", "notetaker/classes")).body?.classes.find(
      (c: { id: string }) => c.id === classA,
    );
    expect(fed.shareUrl).toBe(mine.shareUrl);
  });

  it("takes the notetaker's upload, and shows it only once confirmed", async () => {
    const started = new Date(Date.now() - 3600_000).toISOString();
    expect(
      (
        await call(null, "POST", "notetaker/recordings", {
          classId: classA,
          startedAt: started,
          sizeBytes: 100,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await feed("POST", "notetaker/recordings", {
          classId: "00000000-0000-4000-8000-000000000000",
          startedAt: started,
          sizeBytes: 100,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await feed("POST", "notetaker/recordings", {
          classId: classA,
          startedAt: started,
          sizeBytes: 0,
        })
      ).status,
    ).toBe(400);
    const r = await feed("POST", "notetaker/recordings", {
      classId: classA,
      startedAt: started,
      durationS: 4520,
      sizeBytes: 146_562_035,
    });
    expect(r.status).toBe(200);
    const key = `coach/class-recordings/${classA}/${r.body?.recordingId}.mp4`;
    expect(r.body?.uploadUrl).toBe(`https://spaces.test/put/${key}`);
    expect(storage.uploads.at(-1)).toEqual({ key, contentLength: 146_562_035 });
    const token = (await shareOf(classA)) as string;
    expect(
      (await call(null, "GET", `public/classes/${token}`)).body?.recordings,
    ).toEqual([]);
    expect(
      (
        await feed(
          "POST",
          `notetaker/recordings/${r.body?.recordingId}/complete`,
        )
      ).status,
    ).toBe(200);
    const page = await call(null, "GET", `public/classes/${token}`);
    expect(page.status).toBe(200);
    expect(page.body).toEqual({
      className: "Thursday study",
      timeZone: "America/Chicago",
      recordings: [
        { id: r.body?.recordingId, startedAt: started, durationS: 4520 },
      ],
    });
    const watch = await call(
      null,
      "GET",
      `public/classes/${token}/recordings/${r.body?.recordingId}`,
    );
    expect(watch.body?.url).toBe(`https://spaces.test/get/${key}`);
  });

  it("lists newest first, hides expired ones, and never plays another class's recording", async () => {
    const token = (await shareOf(classA)) as string;
    await conn
      .insertInto("coach_class_recordings")
      .values([
        {
          class_id: classA,
          started_at: new Date(Date.now() - 100 * 86_400_000),
          storage_key: `coach/class-recordings/${classA}/old.mp4`,
          status: "ready",
          expires_at: new Date(Date.now() - 10 * 86_400_000),
        },
        {
          class_id: classA,
          started_at: new Date(Date.now() - 8 * 86_400_000),
          storage_key: `coach/class-recordings/${classA}/week-ago.mp4`,
          status: "ready",
          expires_at: new Date(Date.now() + 82 * 86_400_000),
        },
      ])
      .execute();
    const list = (await call(null, "GET", `public/classes/${token}`)).body
      ?.recordings as Array<{ id: string; startedAt: string }>;
    expect(list.length).toBe(2);
    expect(list[0].startedAt > list[1].startedAt).toBe(true);
    const bToken = (await shareOf(classB)) as string;
    expect(
      (
        await call(
          null,
          "GET",
          `public/classes/${bToken}/recordings/${list[0].id}`,
        )
      ).status,
    ).toBe(404);
    for (const bad of ["nope", "0".repeat(32), "../x"])
      expect((await call(null, "GET", `public/classes/${bad}`)).status).toBe(
        404,
      );
  });

  it("lets the leader replace or turn off their class's link, and no one else", async () => {
    const before = (await shareOf(classA)) as string;
    expect(
      (
        await call(EMAIL(LEADER_B), "POST", `classes/${classA}/share-link`, {
          action: "off",
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(OUTSIDER, "POST", `classes/${classA}/share-link`, {
          action: "off",
        })
      ).status,
    ).toBe(403);
    const fresh = await call(
      EMAIL(LEADER_A),
      "POST",
      `classes/${classA}/share-link`,
      {
        action: "new",
      },
    );
    expect(fresh.status).toBe(200);
    const after = tokenOf(fresh.body?.class.shareUrl);
    expect(after).toMatch(/^[a-f0-9]{32}$/);
    expect(after).not.toBe(before);
    expect((await call(null, "GET", `public/classes/${before}`)).status).toBe(
      404,
    );
    expect((await call(null, "GET", `public/classes/${after}`)).status).toBe(
      200,
    );
    const off = await call(
      EMAIL(LEADER_A),
      "POST",
      `classes/${classA}/share-link`,
      {
        action: "off",
      },
    );
    expect(off.body?.class.shareUrl).toBeNull();
    expect((await call(null, "GET", `public/classes/${after}`)).status).toBe(
      404,
    );
    const back = await call(
      ADMIN,
      "POST",
      `admin/classes/${classA}/share-link`,
      {
        action: "new",
      },
    );
    expect(back.status).toBe(200);
    expect(back.body?.class.shareUrl).toMatch(/\/class\/[a-f0-9]{32}$/);
    expect(
      (
        await call(
          EMAIL(LEADER_A),
          "POST",
          `admin/classes/${classA}/share-link`,
          { action: "off" },
        )
      ).status,
    ).toBe(403);
  });

  it("deletes a recording's file before its row, and keeps the row when storage refuses", async () => {
    const r = await feed("POST", "notetaker/recordings", {
      classId: classB,
      startedAt: new Date().toISOString(),
      sizeBytes: 10,
    });
    const id = r.body?.recordingId as string;
    storage.failDelete = true;
    try {
      expect((await feed("DELETE", `notetaker/recordings/${id}`)).status).toBe(
        500,
      );
    } finally {
      storage.failDelete = false;
    }
    expect(
      await conn
        .selectFrom("coach_class_recordings")
        .select("id")
        .where("id", "=", id)
        .executeTakeFirst(),
    ).toBeDefined();
    expect((await feed("DELETE", `notetaker/recordings/${id}`)).status).toBe(
      200,
    );
    expect(storage.deleted.at(-1)).toBe(
      `coach/class-recordings/${classB}/${id}.mp4`,
    );
    expect((await feed("DELETE", `notetaker/recordings/${id}`)).status).toBe(
      404,
    );
  });

  it("removes a class's recording files with the class", async () => {
    const r = await feed("POST", "notetaker/recordings", {
      classId: classA,
      startedAt: new Date().toISOString(),
      sizeBytes: 10,
    });
    storage.deleted.length = 0;
    expect(
      (await call(EMAIL(LEADER_A), "DELETE", `classes/${classA}`)).status,
    ).toBe(200);
    expect(storage.deleted).toContain(
      `coach/class-recordings/${classA}/${r.body?.recordingId}.mp4`,
    );
    expect(
      await conn
        .selectFrom("coach_class_recordings")
        .select("id")
        .where("class_id", "=", classA)
        .execute(),
    ).toEqual([]);
  });
});
