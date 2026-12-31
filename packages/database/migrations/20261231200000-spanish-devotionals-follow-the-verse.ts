import type { Kysely } from "kysely";
import { publishDevotionals } from "../data/reading-plans/translations/load";
import type Database from "../src/models/Database";

export async function up(db: Kysely<Database>): Promise<void> {
  await publishDevotionals(db, "es", [
    "advent",
    "bible-in-90-days",
    "bible-in-a-year",
    "mcheyne",
    "new-testament-in-90-days",
  ]);
}

export async function down(): Promise<void> {}
