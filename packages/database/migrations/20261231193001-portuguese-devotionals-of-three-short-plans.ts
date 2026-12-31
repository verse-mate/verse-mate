import type { Kysely } from "kysely";
import {
  publishDevotionals,
  takeBackDevotionals,
} from "../data/reading-plans/translations/load";
import type Database from "../src/models/Database";

const PLANS = ["hope", "anxiety-and-peace", "forgiveness"];

export async function up(db: Kysely<Database>): Promise<void> {
  await publishDevotionals(db, "pt", PLANS);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await takeBackDevotionals(db, "pt", PLANS);
}
