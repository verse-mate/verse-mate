import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { faker } from "@faker-js/faker";
import { Elysia } from "elysia";
import cacheConstants from "../shared/cache.constants";
import shared from "../shared/shared.plugin";
import plugin from "./bible.plugin";

const app = new Elysia().use(plugin);
const conn = shared.store.db.getOrCreateConnection();
const cache = shared.store.cache;

let userId: string;
let token: string;
let highlightId: number;
let restoreConnection: (() => void) | undefined;

type Query =
  | "selectFrom"
  | "insertInto"
  | "deleteFrom"
  | "updateTable"
  | "transaction";

const SERVER_ERROR_BODY = {
  error: "INTERNAL_SERVER_ERROR",
  message: "An unexpected error occurred",
};

function databaseError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

function failQuery(method: Query, table: string | null, error: Error) {
  const hits = { count: 0 };
  const failing = new Proxy(conn, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      if (property !== method) return value.bind(target);
      return (name: string, ...rest: unknown[]) => {
        if (table === null || name === table) {
          hits.count += 1;
          throw error;
        }
        return value.call(target, name, ...rest);
      };
    },
  });
  const spy = spyOn(shared.store.db, "getOrCreateConnection").mockReturnValue(
    failing as typeof conn,
  );
  restoreConnection = () => spy.mockRestore();
  return hits;
}

const outage = () =>
  databaseError("57P01", "terminating connection due to administrator command");

const lostConnection = () => new Error("Connection terminated unexpectedly");

function request(method: string, path: string, body?: unknown) {
  return app.handle(
    new Request(`http://localhost/bible${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

const addBookmark = (chapter_number = 2, insight_type?: string) =>
  request("POST", "/book/bookmark/add", {
    user_id: userId,
    book_id: 1,
    chapter_number,
    ...(insight_type ? { insight_type } : {}),
  });

const removeBookmark = (book_id: number | string = 1) =>
  request(
    "DELETE",
    `/book/bookmark/remove?user_id=${userId}&book_id=${book_id}&chapter_number=2`,
  );

const removeBookmarkByPost = () =>
  request("POST", "/book/bookmark/remove", {
    user_id: userId,
    book_id: 1,
    chapter_number: 2,
  });

const recolour = (id: number | string) =>
  request("PUT", `/highlight/${id}`, { user_id: userId, color: "green" });

const removeHighlight = (id: number | string) =>
  request("DELETE", `/highlight/${id}`);

const addHighlight = (chars?: { start_char: number; end_char: number }) =>
  request("POST", "/highlight/add", {
    user_id: userId,
    book_id: 1,
    chapter_number: 2,
    start_verse: 1,
    end_verse: 1,
    color: "yellow",
    ...chars,
  });

const readChapterHighlights = () => request("GET", `/highlights/${userId}/1/1`);

const readAllHighlights = () => request("GET", `/highlights/${userId}`);

beforeAll(async () => {
  const user = await conn
    .insertInto("user")
    .values({
      email: `db-errors-${faker.string.uuid()}@example.test`,
      firstName: faker.person.firstName(),
      lastName: faker.person.lastName(),
      emailVerified: true,
      password: null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  userId = user.id;
  token = await (shared as any).decorator.jwt.sign({ sub: userId });
  await cache.set(cacheConstants.accessToken(userId), [token], "15m");
  const added = await request("POST", "/highlight/add", {
    user_id: userId,
    book_id: 1,
    chapter_number: 1,
    start_verse: 1,
    end_verse: 1,
    color: "yellow",
  });
  expect(added.status).toBe(200);
  highlightId = (await added.json()).highlight.highlight_id;
  expect(typeof highlightId).toBe("number");
});

afterEach(() => {
  restoreConnection?.();
  restoreConnection = undefined;
});

afterAll(async () => {
  if (!userId) return;
  await conn.deleteFrom("favorites").where("user_id", "=", userId).execute();
  await conn
    .deleteFrom("verse_highlights")
    .where("user_id", "=", userId)
    .execute();
  await cache.delete(cacheConstants.accessToken(userId));
  await conn.deleteFrom("user").where("id", "=", userId).execute();
});

describe("a database failure on a bookmark or highlight write", () => {
  it.each([
    ["reading the chapter to bookmark", "selectFrom", "chapters", addBookmark],
    [
      "reading the chapter to unbookmark",
      "selectFrom",
      "chapters",
      removeBookmark,
    ],
    [
      "reading the chapter to unbookmark through the POST route",
      "selectFrom",
      "chapters",
      removeBookmarkByPost,
    ],
    ["adding a bookmark", "insertInto", "favorites", addBookmark],
    ["removing a bookmark", "deleteFrom", "favorites", removeBookmark],
    [
      "removing a bookmark through the POST route",
      "deleteFrom",
      "favorites",
      removeBookmarkByPost,
    ],
    ["adding a highlight", "insertInto", "verse_highlights", addHighlight],
    [
      "adding a highlight by characters",
      "transaction",
      null,
      () => addHighlight({ start_char: 0, end_char: 4 }),
    ],
    [
      "reading a chapter's highlights",
      "selectFrom",
      "verse_highlights",
      readChapterHighlights,
    ],
    [
      "reading all of a user's highlights",
      "selectFrom",
      "verse_highlights",
      readAllHighlights,
    ],
    [
      "recolouring a highlight",
      "updateTable",
      "verse_highlights",
      () => recolour(highlightId),
    ],
    [
      "removing a highlight",
      "deleteFrom",
      "verse_highlights",
      () => removeHighlight(highlightId),
    ],
  ] as const)(
    "answers a server error when %s fails, not a refusal",
    async (_label, method, table, send) => {
      const hits = failQuery(method, table, outage());

      const response = await send();

      expect(hits.count).toBe(1);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(SERVER_ERROR_BODY);
    },
  );

  it("answers a server error for a lost connection that carries no SQL state", async () => {
    const hits = failQuery("insertInto", "favorites", lostConnection());

    const response = await addBookmark();

    expect(hits.count).toBe(1);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(SERVER_ERROR_BODY);
  });
});

describe("a write the database refuses for the data itself", () => {
  it("reports a bookmark saved by a concurrent request as saved", async () => {
    failQuery(
      "insertInto",
      "favorites",
      databaseError("23505", "duplicate key value violates unique constraint"),
    );

    const response = await addBookmark(3);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
  });

  it("still refuses a bookmark whose user or chapter is gone", async () => {
    failQuery(
      "insertInto",
      "favorites",
      databaseError("23503", "violates foreign key constraint"),
    );

    const response = await addBookmark(4);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: false });
  });
});

describe("bookmarking a chapter and its insights", () => {
  it("keeps an insight bookmark beside the chapter's own bookmark", async () => {
    const chapter = await addBookmark(5);
    const insight = await addBookmark(5, "summary");

    expect(await chapter.json()).toEqual({ success: true });
    expect(await insight.json()).toEqual({ success: true });
    const saved = await conn
      .selectFrom("favorites")
      .innerJoin("chapters", "chapters.chapter_id", "favorites.chapter_id")
      .where("favorites.user_id", "=", userId)
      .where("chapters.book_id", "=", 1)
      .where("chapters.chapter_number", "=", 5)
      .select("favorites.insight_type")
      .execute();
    expect(saved.map((row) => row.insight_type).sort()).toEqual([
      null,
      "summary",
    ]);
  });

  it("rejects an insight type the app does not have as bad input", async () => {
    const response = await addBookmark(6, "bogus");

    expect(response.status).toBe(422);
  });
});

describe("an id no row can have", () => {
  it.each([
    ["recolouring a highlight", () => recolour(99_999_999_999)],
    ["removing a highlight", () => removeHighlight(99_999_999_999)],
    ["recolouring a highlight by a fractional id", () => recolour(1.5)],
  ])("is refused, not failed, when %s", async (_label, send) => {
    const response = await send();

    expect(response.status).toBe(200);
    expect((await response.json()).success).toBe(false);
  });

  it("is refused, not failed, when unbookmarking a book past the integer range", async () => {
    const response = await removeBookmark("1e400");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: false });
  });
});

describe("a highlight that is not there", () => {
  it("is refused, not failed, when recoloured", async () => {
    const response = await recolour(2_147_000_000);

    expect(response.status).toBe(200);
    expect((await response.json()).success).toBe(false);
  });

  it("is refused, not failed, when removed", async () => {
    const response = await removeHighlight(2_147_000_000);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: false });
  });
});
