import type { Kysely } from "kysely";
import type Database from "../src/models/Database";

/**
 * The verses a memorize card began with. Verses can be added before and after
 * them, and removing takes off only what was added, so every device needs to
 * know which were there first. Null on cards saved before this was kept.
 */
export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .alterTable("user_memorize_verses")
    .addColumn("main_start", "integer")
    .addColumn("main_end", "integer")
    .execute();
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.schema
    .alterTable("user_memorize_verses")
    .dropColumn("main_start")
    .dropColumn("main_end")
    .execute();
}
