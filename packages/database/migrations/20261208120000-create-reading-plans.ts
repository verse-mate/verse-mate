import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable("reading_plans")
    .addColumn("plan_id", "serial", (col) => col.primaryKey())
    .addColumn("slug", "text", (col) => col.notNull().unique())
    .addColumn("title", "text", (col) => col.notNull())
    .addColumn("description", "text", (col) => col.notNull())
    .addColumn("language_code", "varchar(10)", (col) =>
      col.notNull().defaultTo("en"),
    )
    .addColumn("duration_days", "integer", (col) =>
      col.notNull().check(sql`duration_days > 0`),
    )
    .addColumn("cover_style", "text", (col) => col.notNull())
    .addColumn("publisher_name", "text", (col) => col.notNull())
    .addColumn("publisher_url", "text")
    .addColumn("is_active", "boolean", (col) => col.notNull().defaultTo(true))
    .addColumn("created_at", "timestamp", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .execute();

  await db.schema
    .createTable("reading_plan_days")
    .addColumn("plan_id", "integer", (col) =>
      col.notNull().references("reading_plans.plan_id").onDelete("cascade"),
    )
    .addColumn("day_number", "integer", (col) =>
      col.notNull().check(sql`day_number > 0`),
    )
    .addColumn("title", "text", (col) => col.notNull())
    .addColumn("devotional_text", "text")
    .addColumn("devotional_credit", "text")
    .addPrimaryKeyConstraint("reading_plan_days_pkey", [
      "plan_id",
      "day_number",
    ])
    .addCheckConstraint(
      "reading_plan_days_devotional_credited",
      sql`devotional_text IS NULL OR devotional_credit IS NOT NULL`,
    )
    .execute();

  await db.schema
    .createTable("reading_plan_segments")
    .addColumn("plan_id", "integer", (col) => col.notNull())
    .addColumn("day_number", "integer", (col) => col.notNull())
    .addColumn("position", "integer", (col) =>
      col.notNull().check(sql`position > 0`),
    )
    .addColumn("book_id", "integer", (col) => col.notNull())
    .addColumn("chapter_start", "integer", (col) => col.notNull())
    .addColumn("verse_start", "integer")
    .addColumn("chapter_end", "integer", (col) => col.notNull())
    .addColumn("verse_end", "integer")
    .addPrimaryKeyConstraint("reading_plan_segments_pkey", [
      "plan_id",
      "day_number",
      "position",
    ])
    .addForeignKeyConstraint(
      "reading_plan_segments_day_fkey",
      ["plan_id", "day_number"],
      "reading_plan_days",
      ["plan_id", "day_number"],
      (cb) => cb.onDelete("cascade"),
    )
    .addCheckConstraint(
      "reading_plan_segments_range",
      sql`chapter_end >= chapter_start AND (verse_start IS NULL) = (verse_end IS NULL) AND (chapter_end > chapter_start OR verse_start IS NULL OR verse_end >= verse_start)`,
    )
    .execute();

  await db.schema
    .createTable("reading_plan_shelves")
    .addColumn("shelf_id", "serial", (col) => col.primaryKey())
    .addColumn("slug", "text", (col) => col.notNull().unique())
    .addColumn("title", "text", (col) => col.notNull())
    .addColumn("position", "integer", (col) => col.notNull())
    .execute();

  await db.schema
    .createTable("reading_plan_shelf_items")
    .addColumn("shelf_id", "integer", (col) =>
      col
        .notNull()
        .references("reading_plan_shelves.shelf_id")
        .onDelete("cascade"),
    )
    .addColumn("plan_id", "integer", (col) =>
      col.notNull().references("reading_plans.plan_id").onDelete("cascade"),
    )
    .addColumn("position", "integer", (col) => col.notNull())
    .addPrimaryKeyConstraint("reading_plan_shelf_items_pkey", [
      "shelf_id",
      "plan_id",
    ])
    .execute();

  await db.schema
    .createTable("user_reading_plans")
    .addColumn("subscription_id", "uuid", (col) =>
      col.primaryKey().defaultTo(sql`gen_random_uuid()`),
    )
    .addColumn("user_id", "uuid", (col) => col.notNull().references("user.id"))
    .addColumn("plan_id", "integer", (col) =>
      col.notNull().references("reading_plans.plan_id"),
    )
    .addColumn("start_date", "date", (col) => col.notNull())
    .addColumn("status", "varchar(10)", (col) =>
      col
        .notNull()
        .defaultTo("active")
        .check(sql`status IN ('active', 'completed', 'stopped')`),
    )
    .addColumn("completed_at", "timestamp")
    .addColumn("stopped_at", "timestamp")
    .addColumn("last_read_at", "timestamp")
    .addColumn("created_at", "timestamp", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .execute();

  await sql`
    CREATE UNIQUE INDEX idx_user_reading_plans_one_active
    ON user_reading_plans (user_id, plan_id)
    WHERE status = 'active'
  `.execute(db);

  await db.schema
    .createIndex("idx_user_reading_plans_user")
    .on("user_reading_plans")
    .column("user_id")
    .execute();

  await db.schema
    .createTable("user_reading_plan_progress")
    .addColumn("subscription_id", "uuid", (col) =>
      col
        .notNull()
        .references("user_reading_plans.subscription_id")
        .onDelete("cascade"),
    )
    .addColumn("day_number", "integer", (col) => col.notNull())
    .addColumn("position", "integer", (col) => col.notNull())
    .addColumn("completed_at", "timestamp", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addPrimaryKeyConstraint("user_reading_plan_progress_pkey", [
      "subscription_id",
      "day_number",
      "position",
    ])
    .execute();

  await db.schema
    .createTable("user_reading_days")
    .addColumn("user_id", "uuid", (col) => col.notNull().references("user.id"))
    .addColumn("reading_date", "date", (col) => col.notNull())
    .addColumn("subscription_id", "uuid", (col) =>
      col.notNull().references("user_reading_plans.subscription_id"),
    )
    .addColumn("day_number", "integer", (col) => col.notNull())
    .addColumn("created_at", "timestamp", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addPrimaryKeyConstraint("user_reading_days_pkey", [
      "subscription_id",
      "day_number",
      "reading_date",
    ])
    .execute();

  await db.schema
    .createIndex("idx_user_reading_days_user_date")
    .on("user_reading_days")
    .columns(["user_id", "reading_date"])
    .execute();
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.schema.dropTable("user_reading_days").ifExists().execute();
  await db.schema.dropTable("user_reading_plan_progress").ifExists().execute();
  await db.schema.dropTable("user_reading_plans").ifExists().execute();
  await db.schema.dropTable("reading_plan_shelf_items").ifExists().execute();
  await db.schema.dropTable("reading_plan_shelves").ifExists().execute();
  await db.schema.dropTable("reading_plan_segments").ifExists().execute();
  await db.schema.dropTable("reading_plan_days").ifExists().execute();
  await db.schema.dropTable("reading_plans").ifExists().execute();
}
