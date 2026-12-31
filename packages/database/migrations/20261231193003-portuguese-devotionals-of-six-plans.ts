import type { Kysely } from "kysely";
import {
  publishDevotionals,
  takeBackDevotionals,
} from "../data/reading-plans/translations/load";
import type Database from "../src/models/Database";

const PLANS = [
  "romans-in-16-days",
  "john-in-21-days",
  "acts-in-28-days",
  "psalms-in-30-days",
  "proverbs-in-31-days",
  "gospels-in-30-days",
];

export async function up(db: Kysely<Database>): Promise<void> {
  await publishDevotionals(db, "pt", PLANS);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await takeBackDevotionals(db, "pt", PLANS);
}
