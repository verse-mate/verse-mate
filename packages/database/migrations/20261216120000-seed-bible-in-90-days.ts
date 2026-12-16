import type { Kysely } from "kysely";
import { loadReadingPlanSeed } from "../data/reading-plans/load";
import type Database from "../src/models/Database";

const SLUG = "bible-in-90-days";
const SHELF = "featured";

export async function up(db: Kysely<Database>): Promise<void> {
  const { plans, shelves } = loadReadingPlanSeed();
  const plan = plans.find((p) => p.slug === SLUG);
  const shelf = shelves.find((s) => s.slug === SHELF);
  if (!plan || !shelf) throw new Error(`seed has no ${SLUG} or ${SHELF}`);

  const existing = await db
    .selectFrom("reading_plans")
    .select("plan_id")
    .where("slug", "=", SLUG)
    .executeTakeFirst();

  if (!existing) {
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
    await db
      .insertInto("reading_plan_days")
      .values(
        plan.days.map((day) => ({
          plan_id,
          day_number: day.day_number,
          title: day.title,
          devotional_text: day.devotional_text ?? null,
          devotional_credit: day.devotional_credit ?? null,
        })),
      )
      .execute();
    await db
      .insertInto("reading_plan_segments")
      .values(
        plan.days.flatMap((day) =>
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
        ),
      )
      .execute();
  }

  const { shelf_id } = await db
    .selectFrom("reading_plan_shelves")
    .select("shelf_id")
    .where("slug", "=", SHELF)
    .executeTakeFirstOrThrow();
  const ids = await db
    .selectFrom("reading_plans")
    .select(["plan_id", "slug"])
    .where("slug", "in", shelf.plans)
    .execute();
  const idOf = new Map(ids.map((row) => [row.slug, row.plan_id]));
  await db
    .insertInto("reading_plan_shelf_items")
    .values(
      shelf.plans.map((slug, index) => {
        const plan_id = idOf.get(slug);
        if (plan_id === undefined) {
          throw new Error(`shelf ${SHELF} names unknown plan ${slug}`);
        }
        return { shelf_id, plan_id, position: index + 1 };
      }),
    )
    .onConflict((oc) =>
      oc
        .columns(["shelf_id", "plan_id"])
        .doUpdateSet((eb) => ({ position: eb.ref("excluded.position") })),
    )
    .execute();
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.deleteFrom("reading_plans").where("slug", "=", SLUG).execute();
}
