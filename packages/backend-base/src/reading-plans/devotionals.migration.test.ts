import { afterEach, describe, expect, it } from "bun:test";
import { faker } from "@faker-js/faker";
import { sql } from "database";
import { loadDevotionals } from "database/data/reading-plans/load";
import {
  down,
  up,
} from "database/migrations/20261224120000-reading-plan-devotionals";
import * as corrections from "database/migrations/20261231210100-english-devotionals-follow-the-verse";
import type Database from "database/src/models/Database";
import type { Kysely, Transaction } from "kysely";

import shared, { type db } from "../shared/shared.plugin";
import { addDays } from "./plan-schedule";
import { ReadingPlansService } from "./services/reading-plans.service";

const conn = shared.store.db.getOrCreateConnection();
const today = new Date().toISOString().slice(0, 10);
let committed: string[] = [];

class RolledBack extends Error {}

async function rolledBack(body: (trx: Transaction<Database>) => Promise<void>) {
  const outcome = await conn
    .transaction()
    .execute(async (trx) => {
      await body(trx);
      throw new RolledBack();
    })
    .catch((error: unknown) => error);
  if (!(outcome instanceof RolledBack)) throw outcome;
}

const beforeDevotionals = (
  body: (trx: Transaction<Database>) => Promise<void>,
) =>
  rolledBack(async (trx) => {
    await down(trx);
    await body(trx);
  });

afterEach(async () => {
  if (committed.length === 0) return;
  const runs = conn
    .selectFrom("user_reading_plans")
    .select("subscription_id")
    .where("user_id", "in", committed);
  await conn
    .deleteFrom("user_reading_plan_progress")
    .where("subscription_id", "in", runs)
    .execute();
  await conn
    .deleteFrom("user_reading_plans")
    .where("user_id", "in", committed)
    .execute();
  await conn.deleteFrom("user").where("id", "in", committed).execute();
  committed = [];
});

type Connection = Pick<Kysely<Database>, "insertInto" | "selectFrom">;

async function reader(on: Connection) {
  const { id } = await on
    .insertInto("user")
    .values({
      email: `devotionals-${faker.string.uuid()}@example.test`,
      firstName: "D",
      lastName: "R",
      emailVerified: true,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

async function planId(on: Connection, slug: string) {
  const { plan_id } = await on
    .selectFrom("reading_plans")
    .select("plan_id")
    .where("slug", "=", slug)
    .executeTakeFirstOrThrow();
  return plan_id;
}

async function passagesOf(on: Connection, plan_id: number, day: number) {
  const rows = await on
    .selectFrom("reading_plan_segments")
    .select("position")
    .where("plan_id", "=", plan_id)
    .where("day_number", "=", day)
    .orderBy("position")
    .execute();
  return rows.map((row) => row.position);
}

const readAt = (day: number, position: number) =>
  new Date(Date.UTC(2026, 10, day, 8, position));

async function follow(
  trx: Transaction<Database>,
  options: { slug: string; days: number; status?: "active" | "completed" },
) {
  const { slug, days, status = "active" } = options;
  const user_id = await reader(trx);
  const plan_id = await planId(trx, slug);
  const { subscription_id } = await trx
    .insertInto("user_reading_plans")
    .values({
      user_id,
      plan_id,
      start_date: addDays(today, -days),
      status,
      completed_at: status === "completed" ? readAt(days, 59) : null,
    })
    .returning("subscription_id")
    .executeTakeFirstOrThrow();
  for (let day = 1; day <= days; day++) {
    for (const position of await passagesOf(trx, plan_id, day))
      await trx
        .insertInto("user_reading_plan_progress")
        .values({
          subscription_id,
          day_number: day,
          position,
          completed_at: readAt(day, position),
        })
        .execute();
    await trx
      .insertInto("user_reading_days")
      .values({
        user_id,
        subscription_id,
        day_number: day,
        reading_date: addDays(today, day - days - 1),
      })
      .execute();
  }
  return { user_id, subscription_id, plan_id };
}

async function seenBy(
  trx: Transaction<Database>,
  { user_id, subscription_id }: { user_id: string; subscription_id: string },
) {
  const service = new ReadingPlansService(
    { getOrCreateConnection: () => trx } as unknown as db,
    { isOn: async () => true },
  );
  const { days, ...run } = await service.run(user_id, subscription_id, today);
  return {
    ticked: days.map((day) => day.ticked),
    kept: {
      run,
      completeDays: days
        .filter((day) => day.complete)
        .map((day) => day.day_number),
      mine: await service.myPlans(user_id, today),
      streak: await service.streak(user_id, today),
      badges: await service.badges(user_id, today),
      readingDays: await trx
        .selectFrom("user_reading_days")
        .selectAll()
        .where("user_id", "=", user_id)
        .orderBy("day_number")
        .execute(),
    },
  };
}

async function everything(trx: Transaction<Database>) {
  const { rows } = await sql`
    SELECT 'day' AS kind, plan_id::text AS owner, day_number, 0 AS position,
           devotional_text AS value, devotional_credit AS credit, NULL::timestamp AS at
    FROM reading_plan_days
    UNION ALL
    SELECT 'tick', subscription_id::text, day_number, position, NULL, NULL, completed_at
    FROM user_reading_plan_progress
    UNION ALL
    SELECT 'reading day', subscription_id::text, day_number, 0, reading_date::text, NULL, created_at
    FROM user_reading_days
    ORDER BY 1, 2, 3, 4, 5
  `.execute(trx);
  return Bun.hash(JSON.stringify(rows)).toString();
}

async function theMigrationWaitsForItsLock() {
  const giveUp = Date.now() + 2000;
  while (Date.now() < giveUp) {
    const { rows } = await sql<{ waiting: number }>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
        AND query LIKE 'LOCK TABLE user_reading_plans%'
    `.execute(conn);
    if (rows[0].waiting > 0) return true;
    await Bun.sleep(20);
  }
  return false;
}

describe("the migration that adds the devotionals", () => {
  it("writes each file's text and credit to its plan day", () =>
    beforeDevotionals(async (trx) => {
      await up(trx);
      const rows = await trx
        .selectFrom("reading_plan_days")
        .innerJoin(
          "reading_plans",
          "reading_plans.plan_id",
          "reading_plan_days.plan_id",
        )
        .select(["slug", "day_number", "devotional_text", "devotional_credit"])
        .where("devotional_text", "is not", null)
        .execute();
      const stored = rows.map((row) => [
        `${row.slug} ${row.day_number}`,
        row.devotional_text,
        row.devotional_credit,
      ]);
      const files = loadDevotionals().flatMap((file) =>
        Object.entries(file.days).map(([day, { text }]) => [
          `${file.slug} ${day}`,
          text,
          file.credit,
        ]),
      );
      expect(stored.sort()).toEqual(files.sort());
    }));

  it("keeps days 1 to 10 complete for a reader due on day 11, whose devotional is unread", () =>
    beforeDevotionals(async (trx) => {
      const run = await follow(trx, { slug: "bible-in-a-year", days: 10 });
      const before = await seenBy(trx, run);
      expect(before.kept.run.schedule).toEqual({ kind: "on_track" });
      expect(before.kept.run.completed_days).toBe(10);

      await up(trx);

      const after = await seenBy(trx, run);
      expect(after.kept).toEqual(before.kept);
      expect(after.ticked).toEqual(
        before.ticked.map((day) => (day.length > 0 ? [0, ...day] : [])),
      );
    }));

  it("dates the devotional's tick with the day's last passage", () =>
    beforeDevotionals(async (trx) => {
      const run = await follow(trx, { slug: "bible-in-a-year", days: 2 });
      await up(trx);
      const ticks = await trx
        .selectFrom("user_reading_plan_progress")
        .select(["day_number", "completed_at"])
        .where("subscription_id", "=", run.subscription_id)
        .where("position", "=", 0)
        .orderBy("day_number")
        .execute();
      const last = async (day: number) =>
        (await passagesOf(trx, run.plan_id, day)).at(-1) as number;
      expect(ticks).toEqual([
        { day_number: 1, completed_at: readAt(1, await last(1)) },
        { day_number: 2, completed_at: readAt(2, await last(2)) },
      ]);
    }));

  it("leaves a day with one of its passages ticked incomplete, its devotional unread", () =>
    beforeDevotionals(async (trx) => {
      const run = await follow(trx, { slug: "bible-in-a-year", days: 3 });
      expect(
        (await passagesOf(trx, run.plan_id, 4)).length,
      ).toBeGreaterThanOrEqual(3);
      await trx
        .insertInto("user_reading_plan_progress")
        .values({
          subscription_id: run.subscription_id,
          day_number: 4,
          position: 1,
        })
        .execute();
      const before = await seenBy(trx, run);

      await up(trx);

      const after = await seenBy(trx, run);
      expect(after.kept).toEqual(before.kept);
      expect(after.kept.completeDays).toEqual([1, 2, 3]);
      expect(after.ticked[3]).toEqual([1]);
    }));

  it("keeps a finished plan finished on the same date, with every devotional read", () =>
    beforeDevotionals(async (trx) => {
      const run = await follow(trx, {
        slug: "hope",
        days: 7,
        status: "completed",
      });
      const before = await seenBy(trx, run);

      await up(trx);

      const after = await seenBy(trx, run);
      expect(after.kept).toEqual(before.kept);
      expect(after.kept.run).toMatchObject({
        status: "completed",
        completed_days: 7,
        completed_at: readAt(7, 59).toISOString(),
      });
      expect(after.ticked.every((day) => day[0] === 0)).toBe(true);
    }));

  it("ticks nothing for a reader with no plan or one who has read nothing", () =>
    beforeDevotionals(async (trx) => {
      const noPlan = await reader(trx);
      const unread = await follow(trx, { slug: "hope", days: 0 });
      await up(trx);
      const ticks = await trx
        .selectFrom("user_reading_plan_progress")
        .innerJoin(
          "user_reading_plans",
          "user_reading_plans.subscription_id",
          "user_reading_plan_progress.subscription_id",
        )
        .select("position")
        .where("user_id", "in", [noPlan, unread.user_id])
        .execute();
      expect(ticks).toEqual([]);
    }));

  it("touches neither the devotionals nor the ticks of a plan it has no file for", () =>
    rolledBack(async (trx) => {
      const { plan_id } = await trx
        .insertInto("reading_plans")
        .values({
          slug: "a-publishers-plan",
          title: "A publisher's plan",
          description: "Carries its own devotional",
          duration_days: 2,
          cover_style: "ink",
          publisher_name: "A publisher",
        })
        .returning("plan_id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("reading_plan_days")
        .values(
          [1, 2].map((day_number) => ({
            plan_id,
            day_number,
            title: `Day ${day_number}`,
            devotional_text: "Its own text",
            devotional_credit: "A publisher",
          })),
        )
        .execute();
      await trx
        .insertInto("reading_plan_segments")
        .values(
          [1, 2].map((day_number) => ({
            plan_id,
            day_number,
            position: 1,
            book_id: 43,
            chapter_start: day_number,
            chapter_end: day_number,
          })),
        )
        .execute();
      const { subscription_id } = await follow(trx, {
        slug: "a-publishers-plan",
        days: 2,
      });
      await trx
        .insertInto("user_reading_plan_progress")
        .values({ subscription_id, day_number: 1, position: 0 })
        .execute();
      const state = async () => ({
        days: await trx
          .selectFrom("reading_plan_days")
          .selectAll()
          .where("plan_id", "=", plan_id)
          .orderBy("day_number")
          .execute(),
        ticks: await trx
          .selectFrom("user_reading_plan_progress")
          .selectAll()
          .where("subscription_id", "=", subscription_id)
          .orderBy("day_number")
          .orderBy("position")
          .execute(),
      });
      const before = await state();
      await down(trx);
      expect(await state()).toEqual(before);
      await up(trx);
      expect(await state()).toEqual(before);
    }));

  it("stops, naming the day, when a file has a day the plan does not", () =>
    beforeDevotionals(async (trx) => {
      await trx
        .deleteFrom("reading_plan_days")
        .where("plan_id", "=", await planId(trx, "hope"))
        .where("day_number", "=", 7)
        .execute();
      await expect(up(trx)).rejects.toThrow("hope has no day 7");
    }));

  it("leaves the same state after up, down and up again", () =>
    beforeDevotionals(async (trx) => {
      const run = await follow(trx, { slug: "bible-in-a-year", days: 10 });
      await follow(trx, { slug: "hope", days: 7, status: "completed" });
      await trx
        .insertInto("user_reading_plan_progress")
        .values({
          subscription_id: run.subscription_id,
          day_number: 11,
          position: 1,
        })
        .execute();
      const original = await everything(trx);
      await up(trx);
      const migrated = await everything(trx);
      expect(migrated).not.toBe(original);
      await down(trx);
      expect(await everything(trx)).toBe(original);
      await up(trx);
      expect(await everything(trx)).toBe(migrated);
    }));

  it("waits for a tick another connection is saving and counts the day it completes", async () => {
    const user_id = await reader(conn);
    committed.push(user_id);
    const plan_id = await planId(conn, "hope");
    const { subscription_id } = await conn
      .insertInto("user_reading_plans")
      .values({ user_id, plan_id, start_date: today })
      .returning("subscription_id")
      .executeTakeFirstOrThrow();
    const positions = await passagesOf(conn, plan_id, 1);

    const saving = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const tick = conn.transaction().execute(async (other) => {
      await other
        .selectFrom("user_reading_plans")
        .select("subscription_id")
        .where("subscription_id", "=", subscription_id)
        .forUpdate()
        .execute();
      await other
        .insertInto("user_reading_plan_progress")
        .values(
          positions.map((position) => ({
            subscription_id,
            day_number: 1,
            position,
          })),
        )
        .execute();
      saving.resolve();
      await release.promise;
    });
    await saving.promise;

    let ticked: number[] = [];
    const migration = rolledBack(async (trx) => {
      await up(trx);
      const rows = await trx
        .selectFrom("user_reading_plan_progress")
        .select("position")
        .where("subscription_id", "=", subscription_id)
        .orderBy("position")
        .execute();
      ticked = rows.map((row) => row.position);
    });
    const waited = await theMigrationWaitsForItsLock().finally(release.resolve);
    await tick;
    await migration;

    expect(waited).toBe(true);
    expect(ticked).toEqual([0, ...positions]);
  });
});

describe("the migration that corrects the English devotionals", () => {
  it("replaces the old text in every plan and touches nothing else, forward or back", () =>
    rolledBack(async (trx) => {
      const run = await follow(trx, { slug: "bible-in-a-year", days: 10 });
      await follow(trx, { slug: "hope", days: 7, status: "completed" });
      const corrected = await everything(trx);
      const seen = await seenBy(trx, run);
      await trx
        .updateTable("reading_plan_days")
        .set({ devotional_text: "# The old text" })
        .where("day_number", "in", [3, 200])
        .execute();
      expect(await everything(trx)).not.toBe(corrected);

      await corrections.up(trx);
      expect(await everything(trx)).toBe(corrected);
      expect(await seenBy(trx, run)).toEqual(seen);

      await corrections.down();
      expect(await everything(trx)).toBe(corrected);
    }));

  it("stops, naming the day, when a file has a day the plan does not", () =>
    rolledBack(async (trx) => {
      await trx
        .deleteFrom("reading_plan_days")
        .where("plan_id", "=", await planId(trx, "hope"))
        .where("day_number", "=", 7)
        .execute();
      await expect(corrections.up(trx)).rejects.toThrow("hope has no day 7");
    }));
});
