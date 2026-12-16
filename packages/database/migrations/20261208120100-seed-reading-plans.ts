import type { Kysely } from "kysely";
import { loadReadingPlanSeed } from "../data/reading-plans/load";
import type Database from "../src/models/Database";

const INSERT_CHUNK = 1000;

async function insertInChunks<T>(
  rows: T[],
  insert: (chunk: T[]) => Promise<unknown>,
) {
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    await insert(rows.slice(start, start + INSERT_CHUNK));
  }
}

export async function up(db: Kysely<Database>): Promise<void> {
  const { plans, shelves } = loadReadingPlanSeed();
  const planIds = new Map<string, number>();

  for (const plan of plans) {
    const { plan_id } = await db
      .insertInto("reading_plans")
      .values({
        slug: plan.slug,
        title: plan.title,
        description: plan.description,
        language_code: plan.language_code,
        duration_days: plan.duration_days,
        cover_style: plan.cover_style,
        publisher_name: plan.publisher_name,
        publisher_url: plan.publisher_url,
      })
      .returning("plan_id")
      .executeTakeFirstOrThrow();
    planIds.set(plan.slug, plan_id);

    await insertInChunks(plan.days, (days) =>
      db
        .insertInto("reading_plan_days")
        .values(
          days.map((day) => ({
            plan_id,
            day_number: day.day_number,
            title: day.title,
            devotional_text: day.devotional_text ?? null,
            devotional_credit: day.devotional_credit ?? null,
          })),
        )
        .execute(),
    );

    const segments = plan.days.flatMap((day) =>
      day.segments.map((segment, index) => ({
        plan_id,
        day_number: day.day_number,
        position: index + 1,
        book_id: segment.book_id,
        chapter_start: segment.chapter_start,
        verse_start: segment.verse_start ?? null,
        chapter_end: segment.chapter_end,
        verse_end: segment.verse_end ?? null,
      })),
    );
    await insertInChunks(segments, (chunk) =>
      db.insertInto("reading_plan_segments").values(chunk).execute(),
    );
  }

  for (const [index, shelf] of shelves.entries()) {
    const { shelf_id } = await db
      .insertInto("reading_plan_shelves")
      .values({ slug: shelf.slug, title: shelf.title, position: index + 1 })
      .returning("shelf_id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("reading_plan_shelf_items")
      .values(
        shelf.plans.map((slug, position) => {
          const plan_id = planIds.get(slug);
          if (plan_id === undefined) {
            throw new Error(`shelf ${shelf.slug} names unknown plan ${slug}`);
          }
          return { shelf_id, plan_id, position: position + 1 };
        }),
      )
      .execute();
  }
}

export async function down(db: Kysely<Database>): Promise<void> {
  const { plans, shelves } = loadReadingPlanSeed();
  await db
    .deleteFrom("reading_plan_shelves")
    .where(
      "slug",
      "in",
      shelves.map((shelf) => shelf.slug),
    )
    .execute();
  await db
    .deleteFrom("reading_plans")
    .where(
      "slug",
      "in",
      plans.map((plan) => plan.slug),
    )
    .execute();
}
