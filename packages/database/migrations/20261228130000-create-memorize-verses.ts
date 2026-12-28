import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";

/**
 * Verses an account is memorizing, and how far it has got with each. The
 * verse text is not kept: every device shows it in its own Bible version.
 * A removed verse stays as a tombstone (deleted_at) so the removal reaches
 * the account's other devices.
 */
export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable("user_memorize_verses")
    .addColumn("user_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    // Made on the device that added the verse, so it can be saved offline.
    .addColumn("id", "varchar(64)", (col) => col.notNull())
    .addColumn("version_key", "varchar(32)", (col) => col.notNull())
    .addColumn("book_id", "integer", (col) => col.notNull())
    .addColumn("chapter_number", "integer", (col) => col.notNull())
    .addColumn("verse_start", "integer", (col) => col.notNull())
    .addColumn("verse_end", "integer", (col) => col.notNull())
    .addColumn("step", "smallint", (col) => col.notNull().defaultTo(0))
    .addColumn("right_counts", "jsonb", (col) =>
      col.notNull().defaultTo(sql`'{}'::jsonb`),
    )
    .addColumn("miss_counts", "jsonb", (col) =>
      col.notNull().defaultTo(sql`'{}'::jsonb`),
    )
    .addColumn("memorized_at", "timestamptz")
    .addColumn("refresh_stage", "smallint", (col) => col.notNull().defaultTo(0))
    // The reader's own calendar day, as the device counts days.
    .addColumn("next_refresh", "date")
    .addColumn("created_at", "timestamptz", (col) => col.notNull())
    // The device's time of the last change: the newer change to a verse wins.
    .addColumn("updated_at", "timestamptz", (col) => col.notNull())
    .addColumn("deleted_at", "timestamptz")
    // Set on the removed entry of a verse merged into another: a device that
    // missed the merge still reaches the verse through its old id.
    .addColumn("merged_into", "varchar(64)")
    .addColumn("saved_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addPrimaryKeyConstraint("user_memorize_verses_pkey", ["user_id", "id"])
    .addForeignKeyConstraint(
      "user_memorize_verses_chapter_fkey",
      ["book_id", "chapter_number"],
      "chapters",
      ["book_id", "chapter_number"],
      (constraint) => constraint.onDelete("cascade"),
    )
    .addCheckConstraint(
      "user_memorize_verses_range",
      sql`verse_start >= 1 AND verse_end >= verse_start AND verse_end - verse_start <= 2`,
    )
    .addCheckConstraint(
      "user_memorize_verses_step",
      sql`step BETWEEN 0 AND 4 AND refresh_stage BETWEEN 0 AND 4`,
    )
    .execute();

  // One live entry per passage and account: a verse added on two devices
  // before they synced becomes one entry.
  await sql`
    CREATE UNIQUE INDEX user_memorize_verses_live_passage
    ON user_memorize_verses (user_id, version_key, book_id, chapter_number, verse_start, verse_end)
    WHERE deleted_at IS NULL
  `.execute(db);

  // Memorize is already live on the web for everyone, so its flag starts on:
  // turning it off in the admin hides the feature in the app and on the web.
  await db
    .insertInto("feature_flags")
    .values({
      key: "memorize",
      description:
        "Memorize: the menu entry and the Memorize button on a verse, in the app and on the web",
      enabled: true,
    })
    .onConflict((oc) => oc.column("key").doNothing())
    .execute();
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.deleteFrom("feature_flags").where("key", "=", "memorize").execute();
  await db.schema.dropTable("user_memorize_verses").execute();
}
