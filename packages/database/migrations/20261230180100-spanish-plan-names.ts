import type { Kysely } from "kysely";
import { publishNames } from "../data/reading-plans/translations/load";
import type Database from "../src/models/Database";

export async function up(db: Kysely<Database>): Promise<void> {
  await publishNames(db, "es");
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db
    .deleteFrom("reading_plan_shelf_texts")
    .where("language_code", "=", "es")
    .execute();
  await db
    .deleteFrom("reading_plan_day_texts")
    .where("language_code", "=", "es")
    .execute();
  await db
    .deleteFrom("reading_plan_texts")
    .where("language_code", "=", "es")
    .execute();
}
