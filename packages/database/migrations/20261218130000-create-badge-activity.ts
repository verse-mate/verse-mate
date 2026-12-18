import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable("user_chapter_activity")
    .addColumn("user_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    .addColumn("book_id", "integer", (col) => col.notNull())
    .addColumn("chapter_number", "integer", (col) => col.notNull())
    .addColumn("read_at", "timestamptz")
    .addColumn("heard_at", "timestamptz")
    .addPrimaryKeyConstraint("user_chapter_activity_pkey", [
      "user_id",
      "book_id",
      "chapter_number",
    ])
    .addForeignKeyConstraint(
      "user_chapter_activity_chapter_fkey",
      ["book_id", "chapter_number"],
      "chapters",
      ["book_id", "chapter_number"],
      (constraint) => constraint.onDelete("cascade"),
    )
    .addCheckConstraint(
      "user_chapter_activity_read_or_heard",
      sql`read_at IS NOT NULL OR heard_at IS NOT NULL`,
    )
    .execute();

  await db.schema
    .createTable("user_word_lookups")
    .addColumn("user_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    .addColumn("strongs", "varchar(5)", (col) =>
      col
        .notNull()
        .check(
          sql`strongs ~ '^[GH][0-9]{4}$' AND strongs NOT IN ('G0000', 'H0000')`,
        ),
    )
    .addColumn("looked_up_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addPrimaryKeyConstraint("user_word_lookups_pkey", ["user_id", "strongs"])
    .execute();
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.schema.dropTable("user_word_lookups").execute();
  await db.schema.dropTable("user_chapter_activity").execute();
}
