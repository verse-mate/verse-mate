import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Elysia } from "elysia";

import authPlugin from "../auth/auth.plugin";
import { createTestUser } from "../shared/test-helpers";
import Backend from "./user.plugin";

type TestUser = Awaited<ReturnType<typeof createTestUser>>;
type Activity = {
  chapters_read?: { book_id: number; chapter_number: number }[];
  chapters_heard?: { book_id: number; chapter_number: number }[];
  words_looked_up?: string[];
};

const plugin = new Elysia().use(Backend).use(authPlugin);
let reader: TestUser;
let other: TestUser;

const request = (
  method: "GET" | "POST",
  user: TestUser | null,
  body?: Activity,
) => {
  const headers: Record<string, string> = {};
  if (user) headers.authorization = `Bearer ${user.accessToken}`;
  if (body) headers["content-type"] = "application/json";
  return plugin.handle(
    new Request("http://localhost/user/badge-activity", {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    }),
  );
};

const post = async (user: TestUser, body: Activity) => {
  const response = await request("POST", user, body);
  expect(response.status).toBe(200);
  return response.json();
};

const get = async (user: TestUser) => {
  const response = await request("GET", user);
  expect(response.status).toBe(200);
  return response.json();
};

const chapters = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    book_id: 19,
    chapter_number: (i % 150) + 1,
  }));

describe("badge activity kept with the account", () => {
  beforeAll(async () => {
    reader = await createTestUser();
    other = await createTestUser();
  });

  afterAll(() => {
    Backend.store.db.closeConnection();
    Backend.store.cache.disconnect();
  });

  it("refuses a signed-out reader on both routes", async () => {
    expect((await request("GET", null)).status).toBe(401);
    expect(
      (await request("POST", null, { words_looked_up: ["G26"] })).status,
    ).toBe(401);
  });

  it("starts empty", async () => {
    expect(await get(reader)).toEqual({
      chapters_read: [],
      chapters_heard: [],
      words_looked_up: [],
    });
  });

  it("counts a chapter read twice, or from two requests at once, once", async () => {
    const genesis1 = { chapters_read: [{ book_id: 1, chapter_number: 1 }] };
    await Promise.all([post(reader, genesis1), post(reader, genesis1)]);
    const answer = await post(reader, genesis1);
    expect(answer.chapters_read).toBe(1);
  });

  it("keeps reading and listening to the same chapter on one chapter, counted once each", async () => {
    await post(reader, {
      chapters_read: [{ book_id: 19, chapter_number: 23 }],
    });
    const answer = await post(reader, {
      chapters_heard: [{ book_id: 19, chapter_number: 23 }],
    });
    expect(answer).toMatchObject({ chapters_read: 2, chapters_heard: 1 });
    const rows = await Backend.store.db
      .getOrCreateConnection()
      .selectFrom("user_chapter_activity")
      .where("user_id", "=", reader.userId)
      .where("book_id", "=", 19)
      .where("chapter_number", "=", 23)
      .select(["read_at", "heard_at"])
      .execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.read_at).not.toBeNull();
    expect(rows[0]?.heard_at).not.toBeNull();
  });

  it("counts g26, G26 and G0026 as one word, kept as G0026", async () => {
    const answer = await post(reader, {
      words_looked_up: ["g26", "G26", "G0026"],
    });
    expect(answer.words_looked_up).toBe(1);
    expect((await get(reader)).words_looked_up).toEqual(["G0026"]);
  });

  it("answers what it cannot count in rejected and saves the rest of the batch", async () => {
    const answer = await post(reader, {
      chapters_read: [
        { book_id: 1, chapter_number: 51 },
        { book_id: 43, chapter_number: 3 },
        { book_id: 99999999999, chapter_number: 1 },
      ],
      chapters_heard: [{ book_id: 67, chapter_number: 1 }],
      words_looked_up: ["Q12", "H0430", "G0000", "G0026G0026G0026G0026"],
    });
    expect(answer.rejected).toEqual({
      chapters_read: [
        { book_id: 1, chapter_number: 51 },
        { book_id: 99999999999, chapter_number: 1 },
      ],
      chapters_heard: [{ book_id: 67, chapter_number: 1 }],
      words_looked_up: ["Q12", "G0000", "G0026G0026G0026G0026"],
    });
    const saved = await get(reader);
    expect(saved.chapters_read).toContainEqual({
      book_id: 43,
      chapter_number: 3,
    });
    expect(saved.words_looked_up).toContain("H0430");
  });

  it("counts a chapter sent twice in one request once", async () => {
    const listener = await createTestUser();
    const answer = await post(listener, {
      chapters_heard: [
        { book_id: 43, chapter_number: 3 },
        { book_id: 43, chapter_number: 3 },
      ],
    });
    expect(answer.chapters_heard).toBe(1);
  });

  it("takes a request at exactly the limits: every Bible chapter and 1000 words", async () => {
    const whole = await createTestUser();
    const every = await Backend.store.db
      .getOrCreateConnection()
      .selectFrom("chapters")
      .select(["book_id", "chapter_number"])
      .execute();
    expect(every).toHaveLength(1189);
    const answer = await post(whole, {
      chapters_read: every,
      words_looked_up: Array.from({ length: 1000 }, (_, i) => `H${i + 1}`),
    });
    expect(answer).toMatchObject({
      chapters_read: 1189,
      words_looked_up: 1000,
    });
  });

  it("slows down one account that keeps posting", async () => {
    const busy = await createTestUser();
    const calm = await createTestUser();
    const body = { words_looked_up: ["G26"] };
    for (let i = 0; i < 60; i++) await post(busy, body);
    expect((await request("POST", busy, body)).status).toBe(429);
    expect((await request("POST", calm, body)).status).toBe(200);
  });

  it("refuses a request over the limits and saves nothing of it", async () => {
    const before = await get(reader);
    const tooManyChapters = await request("POST", reader, {
      chapters_read: chapters(1190),
    });
    expect(tooManyChapters.status).toBe(422);
    const tooManyWords = await request("POST", reader, {
      words_looked_up: Array.from({ length: 1001 }, (_, i) => `H${i + 1}`),
    });
    expect(tooManyWords.status).toBe(422);
    expect(await get(reader)).toEqual(before);
  });

  it("never shows one account's activity to another", async () => {
    await post(reader, { chapters_read: [{ book_id: 8, chapter_number: 1 }] });
    expect(await get(other)).toEqual({
      chapters_read: [],
      chapters_heard: [],
      words_looked_up: [],
    });
  });
});
