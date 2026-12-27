import { afterEach, describe, expect, it } from "bun:test";
import { sql } from "database";
import {
  down,
  up,
} from "database/migrations/20261228090000-comment-moderation";
import {
  conn,
  forgetPeople,
  person,
  somewhere,
} from "./moderation.test-helpers";

const TABLES = [
  "comment_stops",
  "comments",
  "hidden_profiles",
  "moderation_decisions",
  "moderation_items",
  "moderation_reports",
  "terms_agreements",
  "user_blocks",
];

class RolledBack extends Error {}

afterEach(forgetPeople);

const comment = async (author_id: string) =>
  conn()
    .insertInto("comments")
    .values({
      ...(await somewhere()),
      author_id,
      body: "words",
      state: "published",
    })
    .returning("id")
    .executeTakeFirstOrThrow();

const item = (subject_id: string, comment_id: string | null) =>
  conn()
    .insertInto("moderation_items")
    .values({
      kind: comment_id ? "reported_comment" : "reported_person",
      subject_id,
      comment_id,
      body: comment_id ? "words" : null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

const report = (reporter_id: string, target: Record<string, string>) =>
  conn()
    .insertInto("moderation_reports")
    .values({
      reporter_id,
      item_id: target.item,
      comment_id: target.comment,
      subject_id: target.subject,
      reason: "insult",
      note: "note",
    })
    .execute();

const failure = (query: Promise<unknown>) =>
  query.then(
    () => null,
    (error: { constraint?: string }) => error.constraint ?? null,
  );

describe("the comment moderation tables", () => {
  it("go away with down and come back with up", async () => {
    const present = async (db: ReturnType<typeof conn>) => {
      const { rows } = await sql<{ name: string }>`
        select table_name as name from information_schema.tables
        where table_schema = current_schema()
          and table_name in (${sql.join(TABLES)})
        order by table_name
      `.execute(db);
      return rows.map(({ name }) => name);
    };
    const seen: string[][] = [];
    const outcome = await conn()
      .transaction()
      .execute(async (trx) => {
        await down(trx as never);
        seen.push(await present(trx));
        await up(trx as never);
        seen.push(await present(trx));
        throw new RolledBack();
      })
      .catch((error: unknown) => error);

    expect(outcome).toBeInstanceOf(RolledBack);
    expect(seen).toEqual([[], TABLES]);
  });

  it("refuse a second open item for the same comment", async () => {
    const writer = await person();
    const { id } = await comment(writer.id);
    const first = await item(writer.id, id);

    expect(await failure(item(writer.id, id))).toBe(
      "moderation_items_one_open_per_comment",
    );

    await conn()
      .updateTable("moderation_items")
      .set({ decided_at: new Date() })
      .where("id", "=", first.id)
      .execute();
    expect(await failure(item(writer.id, id))).toBeNull();
  });

  it("refuse a second open item for the same person", async () => {
    const reported = await person();
    await item(reported.id, null);

    expect(await failure(item(reported.id, null))).toBe(
      "moderation_items_one_open_per_person",
    );
  });

  it("refuse a second report of a comment by the same person", async () => {
    const [writer, reader] = [await person(), await person()];
    const { id } = await comment(writer.id);
    const target = {
      item: (await item(writer.id, id)).id,
      comment: id,
      subject: writer.id,
    };
    await report(reader.id, target);

    expect(await failure(report(reader.id, target))).toBe(
      "moderation_reports_one_per_reader_and_comment",
    );
  });

  it("allow one stop and one hidden profile in force per person", async () => {
    const reader = await person();
    const stop = () =>
      conn()
        .insertInto("comment_stops")
        .values({ user_id: reader.id, reason: "insults" })
        .execute();
    const hide = () =>
      conn()
        .insertInto("hidden_profiles")
        .values({ user_id: reader.id })
        .execute();
    await stop();
    await hide();

    expect(await failure(stop())).toBe("comment_stops_one_in_force");
    expect(await failure(hide())).toBe("hidden_profiles_one_in_force");

    await conn()
      .updateTable("comment_stops")
      .set({ ended_at: new Date() })
      .where("user_id", "=", reader.id)
      .execute();
    expect(await failure(stop())).toBeNull();
  });

  it("refuse blocking oneself", async () => {
    const reader = await person();

    expect(
      await failure(
        conn()
          .insertInto("user_blocks")
          .values({ blocker_id: reader.id, blocked_id: reader.id })
          .execute(),
      ),
    ).toBe("user_blocks_two_people");
  });

  it("keep a stop and its reason when the staff member leaves", async () => {
    const [reader, staff] = [await person(), await person()];
    await conn()
      .insertInto("comment_stops")
      .values({ user_id: reader.id, reason: "insults", stopped_by: staff.id })
      .execute();

    await conn().deleteFrom("user").where("id", "=", staff.id).execute();

    const stop = await conn()
      .selectFrom("comment_stops")
      .select(["reason", "stopped_by"])
      .where("user_id", "=", reader.id)
      .executeTakeFirstOrThrow();
    expect(stop).toEqual({ reason: "insults", stopped_by: null });
  });
});
