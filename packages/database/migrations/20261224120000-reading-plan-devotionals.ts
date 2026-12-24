import { type Kysely, sql } from "kysely";
import { loadDevotionals } from "../data/reading-plans/load";
import type Database from "../src/models/Database";

async function holdNewTicks(db: Kysely<Database>) {
  await sql`SET LOCAL lock_timeout = '5s'`.execute(db);
  await sql`LOCK TABLE user_reading_plans IN EXCLUSIVE MODE`.execute(db);
}

export async function up(db: Kysely<Database>): Promise<void> {
  const files = loadDevotionals();
  await holdNewTicks(db);

  for (const { slug, credit, days } of files) {
    const dayNumbers = Object.keys(days).map(Number);
    const texts = Object.values(days).map((day) => day.text);
    const { rows } = await sql<{ day_number: number }>`
      UPDATE reading_plan_days AS day
      SET devotional_text = written.text, devotional_credit = ${credit}
      FROM reading_plans AS plan,
        unnest(${dayNumbers}::int[], ${texts}::text[]) AS written (day_number, text)
      WHERE plan.slug = ${slug}
        AND day.plan_id = plan.plan_id
        AND day.day_number = written.day_number
      RETURNING day.day_number
    `.execute(db);
    const updated = new Set(rows.map((row) => row.day_number));
    const missing = dayNumbers.filter((day) => !updated.has(day));
    if (missing.length > 0)
      throw new Error(`${slug} has no day ${missing.join(", ")}`);
  }

  await sql`
    INSERT INTO user_reading_plan_progress
      (subscription_id, day_number, position, completed_at)
    SELECT tick.subscription_id, tick.day_number, 0, max(tick.completed_at)
    FROM user_reading_plan_progress AS tick
    JOIN user_reading_plans AS run USING (subscription_id)
    JOIN reading_plans AS plan ON plan.plan_id = run.plan_id
    JOIN reading_plan_segments AS passage
      ON passage.plan_id = run.plan_id
      AND passage.day_number = tick.day_number
      AND passage.position = tick.position
    WHERE plan.slug = ANY(${files.map((file) => file.slug)}::text[])
    GROUP BY tick.subscription_id, tick.day_number, run.plan_id
    HAVING count(*) = (
      SELECT count(*) FROM reading_plan_segments AS required
      WHERE required.plan_id = run.plan_id
        AND required.day_number = tick.day_number
    )
    ON CONFLICT DO NOTHING
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  const slugs = loadDevotionals().map((file) => file.slug);
  await holdNewTicks(db);
  await sql`
    DELETE FROM user_reading_plan_progress AS tick
    USING user_reading_plans AS run, reading_plans AS plan
    WHERE tick.position = 0
      AND run.subscription_id = tick.subscription_id
      AND plan.plan_id = run.plan_id
      AND plan.slug = ANY(${slugs}::text[])
  `.execute(db);
  await sql`
    UPDATE reading_plan_days AS day
    SET devotional_text = NULL, devotional_credit = NULL
    FROM reading_plans AS plan
    WHERE plan.plan_id = day.plan_id
      AND plan.slug = ANY(${slugs}::text[])
  `.execute(db);
}
