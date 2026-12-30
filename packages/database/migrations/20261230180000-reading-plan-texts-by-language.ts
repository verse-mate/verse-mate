import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";

const notEnglish = sql<boolean>`language_code <> 'en'`;

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable("reading_plan_texts")
    .addColumn("plan_id", "integer", (col) =>
      col.notNull().references("reading_plans.plan_id").onDelete("cascade"),
    )
    .addColumn("language_code", "varchar(10)", (col) =>
      col.notNull().check(notEnglish),
    )
    .addColumn("title", "text", (col) => col.notNull())
    .addColumn("description", "text", (col) => col.notNull())
    .addPrimaryKeyConstraint("reading_plan_texts_pkey", [
      "plan_id",
      "language_code",
    ])
    .execute();

  await db.schema
    .createTable("reading_plan_day_texts")
    .addColumn("plan_id", "integer", (col) => col.notNull())
    .addColumn("day_number", "integer", (col) => col.notNull())
    .addColumn("language_code", "varchar(10)", (col) =>
      col.notNull().check(notEnglish),
    )
    .addColumn("title", "text")
    .addColumn("devotional_text", "text")
    .addPrimaryKeyConstraint("reading_plan_day_texts_pkey", [
      "plan_id",
      "day_number",
      "language_code",
    ])
    .addForeignKeyConstraint(
      "reading_plan_day_texts_day_fkey",
      ["plan_id", "day_number"],
      "reading_plan_days",
      ["plan_id", "day_number"],
      (cb) => cb.onDelete("cascade"),
    )
    .execute();

  await db.schema
    .createTable("reading_plan_shelf_texts")
    .addColumn("shelf_id", "integer", (col) =>
      col
        .notNull()
        .references("reading_plan_shelves.shelf_id")
        .onDelete("cascade"),
    )
    .addColumn("language_code", "varchar(10)", (col) =>
      col.notNull().check(notEnglish),
    )
    .addColumn("title", "text", (col) => col.notNull())
    .addPrimaryKeyConstraint("reading_plan_shelf_texts_pkey", [
      "shelf_id",
      "language_code",
    ])
    .execute();
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.schema.dropTable("reading_plan_shelf_texts").ifExists().execute();
  await db.schema.dropTable("reading_plan_day_texts").ifExists().execute();
  await db.schema.dropTable("reading_plan_texts").ifExists().execute();
}
