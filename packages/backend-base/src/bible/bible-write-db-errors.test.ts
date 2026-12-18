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
import cacheConstants from "../shared/cache.constants";
import shared from "../shared/shared.plugin";
import plugin from "./bible.plugin";

const conn = shared.store.db.getOrCreateConnection();
const cache = shared.store.cache;

let userId: string;
let token: string;
let highlightId: number;

type Write = "insertInto" | "deleteFrom" | "updateTable";

function databaseError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

function failWrite(method: Write, table: string, error: Error) {
  const failing = new Proxy(conn, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      if (property !== method) return value.bind(target);
      return (name: string, ...rest: unknown[]) => {
        if (name === table) throw error;
        return value.call(target, name, ...rest);
      };
    },
  });
  return spyOn(shared.store.db, "getOrCreateConnection").mockReturnValue(
    failing as typeof conn,
  );
}

const outage = () =>
  databaseError("57P01", "terminating connection due to administrator command");

function request(method: string, path: string, body?: unknown) {
  return plugin.handle(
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

const addBookmark = (chapter_number = 2) =>
  request("POST", "/book/bookmark/add", {
    user_id: userId,
    book_id: 1,
    chapter_number,
  });

const removeBookmark = () =>
  request(
    "DELETE",
    `/book/bookmark/remove?user_id=${userId}&book_id=1&chapter_number=2`,
  );

const removeBookmarkByPost = () =>
  request("POST", "/book/bookmark/remove", {
    user_id: userId,
    book_id: 1,
    chapter_number: 2,
  });

const recolour = (id: number) =>
  request("PUT", `/highlight/${id}`, { user_id: userId, color: "green" });

const removeHighlight = (id: number) => request("DELETE", `/highlight/${id}`);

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
  highlightId = (await added.json()).highlight.highlight_id;
});

afterEach(() => {
  (shared.store.db.getOrCreateConnection as any).mockRestore?.();
});

afterAll(async () => {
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
    ["adding a bookmark", "insertInto", "favorites", addBookmark],
    ["removing a bookmark", "deleteFrom", "favorites", removeBookmark],
    [
      "removing a bookmark through the POST route",
      "deleteFrom",
      "favorites",
      removeBookmarkByPost,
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
      failWrite(method, table, outage());

      const response = await send();

      expect(response.status).toBe(500);
      expect(JSON.stringify(await response.json())).not.toContain(
        "administrator command",
      );
    },
  );
});

describe("a write the database refuses for the data itself", () => {
  it("still refuses a bookmark the unique index rejects", async () => {
    failWrite(
      "insertInto",
      "favorites",
      databaseError("23505", "duplicate key value violates unique constraint"),
    );

    const response = await addBookmark(3);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: false });
  });

  it("still refuses a bookmark whose user or chapter is gone", async () => {
    failWrite(
      "insertInto",
      "favorites",
      databaseError("23503", "violates foreign key constraint"),
    );

    const response = await addBookmark(4);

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
