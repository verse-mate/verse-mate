import { type Kysely, sql } from "kysely";
import { loadDevotionals } from "../data/reading-plans/load";
import type Database from "../src/models/Database";

export async function up(db: Kysely<Database>): Promise<void> {
  for (const { slug, days } of loadDevotionals()) {
    const dayNumbers = Object.keys(days).map(Number);
    const texts = Object.values(days).map((day) => day.text);
    const { rows } = await sql<{ day_number: number }>`
      UPDATE reading_plan_days AS day
      SET devotional_text = written.text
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
}

export async function down(): Promise<void> {}
