import { describe, expect, it } from "bun:test";
import { faker } from "@faker-js/faker";
import { sql } from "database";
import {
  down,
  up,
} from "database/migrations/20261226210000-plans-with-friends";
import shared from "../shared/shared.plugin";

type Conn = ReturnType<typeof shared.store.db.getOrCreateConnection>;

class RolledBack extends Error {}

const undone = (work: (trx: Conn) => Promise<void>) =>
  shared.store.db
    .getOrCreateConnection()
    .transaction()
    .execute(async (trx) => {
      await work(trx);
      throw new RolledBack();
    })
    .catch((error: unknown) => {
      if (!(error instanceof RolledBack)) throw error;
    });

const failure = (query: Promise<unknown>) =>
  query.then(
    () => null,
    (error: { constraint?: string }) => error.constraint ?? null,
  );

const added = async (trx: Conn) => {
  const { rows } = await sql<{ name: string }>`
    select distinct case
      when table_name like 'plan\_group%' then table_name
      else table_name || '.' || column_name
    end as name
    from information_schema.columns
    where table_schema = current_schema()
      and (
        table_name like 'plan\_group%'
        or (table_name, column_name) in (
          ('comments', 'day_number'),
          ('comments', 'group_id'),
          ('device_tokens', 'daily_verse'),
          ('device_tokens', 'friends_activity'),
          ('user_reading_plans', 'counts_from_day')
        )
      )
    order by name
  `.execute(trx);
  return rows.map(({ name }) => name);
};

const reader = (trx: Conn) =>
  trx
    .insertInto("user")
    .values({
      email: `groups-${faker.string.uuid()}@example.test`,
      firstName: "Reader",
      lastName: "Test",
      emailVerified: true,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

const hope = async (trx: Conn) =>
  (
    await trx
      .selectFrom("reading_plans")
      .select("plan_id")
      .where("slug", "=", "hope")
      .executeTakeFirstOrThrow()
  ).plan_id;

const runOf = async (trx: Conn, user_id: string) =>
  trx
    .insertInto("user_reading_plans")
    .values({ user_id, plan_id: await hope(trx), start_date: "2027-01-05" })
    .returning(["subscription_id", "counts_from_day"])
    .executeTakeFirstOrThrow();

const groupOf = async (trx: Conn, host_id: string, invite_code: string) =>
  (
    await trx
      .insertInto("plan_groups")
      .values({
        plan_id: await hope(trx),
        start_date: "2027-01-05",
        host_id,
        invite_code,
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;

describe("the tables of plans with friends", () => {
  it("go away with down and come back with up", () =>
    undone(async (trx) => {
      const before = await added(trx);
      await down(trx as never);
      expect(await added(trx)).toEqual([]);
      await up(trx as never);
      expect(await added(trx)).toEqual(before);
      expect(before).toEqual([
        "comments.day_number",
        "comments.group_id",
        "device_tokens.daily_verse",
        "device_tokens.friends_activity",
        "plan_group_members",
        "plan_group_notices",
        "plan_groups",
        "user_reading_plans.counts_from_day",
      ]);
    }));

  it("take the comments of the shared plans along, so that up works again", () =>
    undone(async (trx) => {
      const { id: author_id } = await reader(trx);
      const group_id = await groupOf(trx, author_id, "a".repeat(16));
      await trx
        .insertInto("comments")
        .values({
          author_id,
          group_id,
          day_number: 1,
          body: "Well said",
          state: "published",
        })
        .execute();
      await down(trx as never);
      await up(trx as never);
      expect(await trx.selectFrom("comments").select("id").execute()).toEqual(
        [],
      );
    }));

  it("leave a phone that was there wanting the verse of the day and no more, and a run counting from day 1", () =>
    undone(async (trx) => {
      await down(trx as never);
      const { id } = await reader(trx);
      const phone = await trx
        .insertInto("device_tokens")
        .values({ user_id: id, token: "phone", platform: "ios" })
        .returning("id")
        .executeTakeFirstOrThrow();
      const { rows } = await sql<{ subscription_id: string }>`
        insert into user_reading_plans (user_id, plan_id, start_date)
        values (${id}, ${await hope(trx)}, '2027-01-05')
        returning subscription_id
      `.execute(trx);
      await up(trx as never);

      expect(
        await trx
          .selectFrom("device_tokens")
          .select(["daily_verse", "friends_activity"])
          .where("id", "=", phone.id)
          .executeTakeFirst(),
      ).toEqual({ daily_verse: true, friends_activity: false });
      expect(
        await trx
          .selectFrom("user_reading_plans")
          .select("counts_from_day")
          .where("subscription_id", "=", rows[0].subscription_id)
          .executeTakeFirst(),
      ).toEqual({ counts_from_day: 1 });
    }));

  it("refuse one run in two current groups, and allow it once it left the first", () =>
    undone(async (trx) => {
      const { id: user_id } = await reader(trx);
      const { subscription_id } = await runOf(trx, user_id);
      const [first, second, third] = [
        await groupOf(trx, user_id, "a".repeat(16)),
        await groupOf(trx, user_id, "b".repeat(16)),
        await groupOf(trx, user_id, "c".repeat(16)),
      ];
      const joins = (group_id: string) =>
        trx
          .insertInto("plan_group_members")
          .values({ group_id, user_id, subscription_id })
          .execute();
      await joins(first);
      await trx
        .updateTable("plan_group_members")
        .set({ left_at: new Date() })
        .where("group_id", "=", first)
        .execute();

      expect(await failure(joins(second))).toBeNull();
      expect(await failure(joins(third))).toBe(
        "plan_group_members_one_group_per_run",
      );
    }));

  it("refuse two groups with the same invitation", () =>
    undone(async (trx) => {
      const { id } = await reader(trx);
      await groupOf(trx, id, "a".repeat(16));

      expect(await failure(groupOf(trx, id, "a".repeat(16)))).toBe(
        "plan_groups_invite_code_key",
      );
    }));

  it("keep a host whose group is not handed over from being erased", () =>
    undone(async (trx) => {
      const { id } = await reader(trx);
      await groupOf(trx, id, "a".repeat(16));

      expect(
        await failure(trx.deleteFrom("user").where("id", "=", id).execute()),
      ).toBe("plan_groups_host_id_fkey");
    }));
});
