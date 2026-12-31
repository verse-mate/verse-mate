import { type Kysely, sql } from "kysely";
import { loadDevotionals } from "../data/reading-plans/load";
import type Database from "../src/models/Database";

export async function up(db: Kysely<Database>): Promise<void> {
  for (const { slug, days } of loadDevotionals()) {
    const dayNumbers = Object.keys(days).map(Number);
    const texts = Object.values(days).map((day) => day.text);
    await sql`
      UPDATE reading_plan_days AS day
      SET devotional_text = written.text
      FROM reading_plans AS plan,
        unnest(${dayNumbers}::int[], ${texts}::text[]) AS written (day_number, text)
      WHERE plan.slug = ${slug}
        AND day.plan_id = plan.plan_id
        AND day.day_number = written.day_number
        AND day.devotional_text IS DISTINCT FROM written.text
    `.execute(db);
  }
}

export async function down(): Promise<void> {}
