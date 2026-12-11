import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { Elysia } from "elysia";

import authPlugin from "../auth/auth.plugin";
import { createTestUser } from "../shared/test-helpers";
import Backend from "./bible.plugin";

type TestUser = Awaited<ReturnType<typeof createTestUser>>;

const plugin = new Elysia().use(Backend).use(authPlugin);
let reader: TestUser;
const noteContent = `note-${crypto.randomUUID()}`;

const call = async (method: string, path: string, body?: unknown) => {
  const headers: Record<string, string> = {
    authorization: `Bearer ${reader.accessToken}`,
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await plugin.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  expect(response.status).toBe(200);
  return response.json();
};

const loggedLines = (spies: ReturnType<typeof spyOn>[]) =>
  spies.flatMap((spy) =>
    spy.mock.calls.map((args: unknown[]) =>
      args
        .map((arg) => (typeof arg === "string" ? arg : Bun.inspect(arg)))
        .join(" "),
    ),
  );

describe("a reader's bookmarks, notes and highlights", () => {
  beforeAll(async () => {
    reader = await createTestUser();
  });

  afterAll(async () => {
    if (!reader) return;
    await plugin.store.db
      .getOrCreateConnection()
      .deleteFrom("user")
      .where("id", "=", reader.userId)
      .execute();
  });

  it("are read and written without logging the reader's id", async () => {
    const spies = [
      spyOn(console, "log"),
      spyOn(console, "info"),
      spyOn(console, "debug"),
      spyOn(console, "warn"),
      spyOn(console, "error"),
    ];
    let lines: string[] = [];
    try {
      const user_id = reader.userId;
      await call("POST", "/bible/book/bookmark/add", {
        user_id,
        book_id: 1,
        chapter_number: 3,
      });
      await call("GET", `/bible/book/bookmarks/${user_id}`);
      await call(
        "DELETE",
        `/bible/book/bookmark/remove?user_id=${user_id}&book_id=1&chapter_number=3`,
      );
      await call("POST", "/bible/book/bookmark/add", {
        user_id,
        book_id: 1,
        chapter_number: 3,
      });
      await call("POST", "/bible/book/bookmark/remove", {
        user_id,
        book_id: 1,
        chapter_number: 3,
      });

      const { note } = await call("POST", "/bible/book/note/add", {
        user_id,
        book_id: 1,
        chapter_number: 2,
        content: noteContent,
      });
      await call("GET", `/bible/book/notes/${user_id}`);
      await call("PUT", "/bible/book/note/update", {
        note_id: note.note_id,
        content: "an edited note",
      });
      await call("DELETE", `/bible/book/note/remove?note_id=${note.note_id}`);

      const { highlight } = await call("POST", "/bible/highlight/add", {
        user_id,
        book_id: 2,
        chapter_number: 4,
        start_verse: 5,
        end_verse: 5,
        color: "yellow",
      });
      await call("PUT", `/bible/highlight/${highlight.highlight_id}`, {
        user_id,
        color: "green",
      });
      await call("GET", `/bible/highlights/${user_id}`);
      await call("GET", `/bible/highlights/${user_id}/2/4`);
      await call("DELETE", `/bible/highlight/${highlight.highlight_id}`);
    } finally {
      lines = loggedLines(spies);
      for (const spy of spies) spy.mockRestore();
    }

    expect(
      lines.filter(
        (line) => line.includes(reader.userId) || line.includes(noteContent),
      ),
    ).toEqual([]);
  });
});
