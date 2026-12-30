import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";

const oneOf = (column: string, values: string[]) =>
  sql`${sql.ref(column)} in (${sql.join(values.map((value) => sql.lit(value)))})`;

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable("comments")
    .addColumn("id", "uuid", (col) =>
      col.primaryKey().defaultTo(sql`gen_random_uuid()`),
    )
    .addColumn("author_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    .addColumn("body", "text", (col) => col.notNull())
    .addColumn("state", "text", (col) =>
      col
        .notNull()
        .check(
          oneOf("state", [
            "waiting",
            "published",
            "refused",
            "help",
            "removed",
            "unsent",
          ]),
        ),
    )
    .addColumn("answered_late", "boolean", (col) =>
      col.notNull().defaultTo(false),
    )
    .addColumn("answer_seen_at", "timestamptz")
    .addColumn("created_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addColumn("published_at", "timestamptz")
    .addColumn("approved_at", "timestamptz")
    .execute();

  await db.schema
    .createIndex("comments_author_idx")
    .on("comments")
    .column("author_id")
    .execute();

  await db.schema
    .createIndex("comments_waiting_idx")
    .on("comments")
    .column("created_at")
    .where(sql.ref("state"), "=", sql.lit("waiting"))
    .execute();

  await db.schema
    .createTable("moderation_items")
    .addColumn("id", "uuid", (col) =>
      col.primaryKey().defaultTo(sql`gen_random_uuid()`),
    )
    .addColumn("kind", "text", (col) =>
      col
        .notNull()
        .check(
          oneOf("kind", [
            "refused",
            "help",
            "reported_comment",
            "reported_person",
          ]),
        ),
    )
    .addColumn("subject_id", "uuid", (col) =>
      col.references("user.id").onDelete("cascade"),
    )
    .addColumn("kept_name", "text")
    .addColumn("kept_email", "text")
    .addColumn("comment_id", "uuid", (col) =>
      col.references("comments.id").onDelete("set null"),
    )
    .addColumn("comment_at", "timestamptz")
    .addColumn("comment_gone_at", "timestamptz")
    .addColumn("body", "text")
    .addColumn("language", "text")
    .addColumn("context_ids", sql`uuid[]`, (col) =>
      col.notNull().defaultTo(sql`'{}'`),
    )
    .addColumn("rule", "text")
    .addColumn("safety", "boolean", (col) => col.notNull().defaultTo(false))
    .addColumn("urgent", "boolean", (col) => col.notNull().defaultTo(false))
    .addColumn("hidden_by_check", "boolean", (col) =>
      col.notNull().defaultTo(false),
    )
    .addColumn("opened_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addColumn("reminded_at", "timestamptz")
    .addColumn("decided_at", "timestamptz")
    .addColumn("erased_at", "timestamptz")
    .addColumn("urgent_at", "timestamptz")
    .addCheckConstraint(
      "moderation_items_urgent_since",
      sql`urgent = (urgent_at is not null)`,
    )
    .execute();

  await db.schema
    .createIndex("moderation_items_one_open_per_comment")
    .unique()
    .on("moderation_items")
    .column("comment_id")
    .where(sql.ref("decided_at"), "is", null)
    .execute();

  await db.schema
    .createIndex("moderation_items_one_open_per_person")
    .unique()
    .on("moderation_items")
    .column("subject_id")
    .where(sql.ref("decided_at"), "is", null)
    .where(sql.ref("kind"), "=", sql.lit("reported_person"))
    .execute();

  await db.schema
    .createIndex("moderation_items_subject_idx")
    .on("moderation_items")
    .column("subject_id")
    .execute();

  await db.schema
    .createIndex("moderation_items_comment_idx")
    .on("moderation_items")
    .column("comment_id")
    .execute();

  await db.schema
    .createIndex("moderation_items_decided_idx")
    .on("moderation_items")
    .column("decided_at")
    .execute();

  await db.schema
    .createTable("moderation_decisions")
    .addColumn("id", "uuid", (col) =>
      col.primaryKey().defaultTo(sql`gen_random_uuid()`),
    )
    .addColumn("item_id", "uuid", (col) =>
      col.notNull().references("moderation_items.id").onDelete("cascade"),
    )
    .addColumn("decision", "text", (col) =>
      col
        .notNull()
        .check(
          oneOf("decision", [
            "publish",
            "keep_refused",
            "answered",
            "remove",
            "keep",
            "hide",
            "no_action",
          ]),
        ),
    )
    .addColumn("wrote", "boolean")
    .addColumn("stopped", "boolean", (col) => col.notNull().defaultTo(false))
    .addColumn("decided_by", "uuid", (col) =>
      col.references("user.id").onDelete("set null"),
    )
    .addColumn("decided_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .execute();

  await db.schema
    .createIndex("moderation_decisions_item_idx")
    .on("moderation_decisions")
    .columns(["item_id", "decided_at"])
    .execute();

  await db.schema
    .createIndex("moderation_decisions_decided_by_idx")
    .on("moderation_decisions")
    .column("decided_by")
    .execute();

  await db.schema
    .createTable("moderation_reports")
    .addColumn("id", "uuid", (col) =>
      col.primaryKey().defaultTo(sql`gen_random_uuid()`),
    )
    .addColumn("item_id", "uuid", (col) =>
      col.references("moderation_items.id").onDelete("cascade"),
    )
    .addColumn("comment_id", "uuid", (col) =>
      col.references("comments.id").onDelete("set null"),
    )
    .addColumn("subject_id", "uuid", (col) =>
      col.references("user.id").onDelete("cascade"),
    )
    .addColumn("reporter_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    .addColumn("reason", "text", (col) => col.notNull())
    .addColumn("note", "text")
    .addColumn("created_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addUniqueConstraint("moderation_reports_one_per_reader_and_comment", [
      "comment_id",
      "reporter_id",
    ])
    .addUniqueConstraint("moderation_reports_one_per_reader_and_reason", [
      "item_id",
      "reporter_id",
      "reason",
    ])
    .execute();

  await db.schema
    .createIndex("moderation_reports_reporter_idx")
    .on("moderation_reports")
    .columns(["reporter_id", "created_at"])
    .execute();

  await db.schema
    .createIndex("moderation_reports_subject_idx")
    .on("moderation_reports")
    .column("subject_id")
    .execute();

  await db.schema
    .createTable("user_blocks")
    .addColumn("blocker_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    .addColumn("blocked_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    .addColumn("created_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addPrimaryKeyConstraint("user_blocks_pkey", ["blocker_id", "blocked_id"])
    .addCheckConstraint("user_blocks_two_people", sql`blocker_id <> blocked_id`)
    .execute();

  await db.schema
    .createIndex("user_blocks_blocked_idx")
    .on("user_blocks")
    .column("blocked_id")
    .execute();

  await db.schema
    .createTable("terms_agreements")
    .addColumn("user_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    .addColumn("version", "integer", (col) => col.notNull())
    .addColumn("agreed_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addPrimaryKeyConstraint("terms_agreements_pkey", ["user_id", "version"])
    .execute();

  await db.schema
    .createTable("comment_stops")
    .addColumn("id", "uuid", (col) =>
      col.primaryKey().defaultTo(sql`gen_random_uuid()`),
    )
    .addColumn("user_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    .addColumn("stopped_by", "uuid", (col) =>
      col.references("user.id").onDelete("set null"),
    )
    .addColumn("reason", "text", (col) => col.notNull())
    .addColumn("created_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addColumn("ended_by", "uuid", (col) =>
      col.references("user.id").onDelete("set null"),
    )
    .addColumn("ended_at", "timestamptz")
    .execute();

  await db.schema
    .createIndex("comment_stops_one_in_force")
    .unique()
    .on("comment_stops")
    .column("user_id")
    .where(sql.ref("ended_at"), "is", null)
    .execute();

  await db.schema
    .createIndex("comment_stops_user_idx")
    .on("comment_stops")
    .column("user_id")
    .execute();

  await db.schema
    .createTable("hidden_profiles")
    .addColumn("id", "uuid", (col) =>
      col.primaryKey().defaultTo(sql`gen_random_uuid()`),
    )
    .addColumn("user_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    .addColumn("item_id", "uuid", (col) =>
      col.references("moderation_items.id").onDelete("set null"),
    )
    .addColumn("hidden_by", "uuid", (col) =>
      col.references("user.id").onDelete("set null"),
    )
    .addColumn("created_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addColumn("ended_by", "uuid", (col) =>
      col.references("user.id").onDelete("set null"),
    )
    .addColumn("ended_at", "timestamptz")
    .execute();

  await db.schema
    .createIndex("hidden_profiles_one_in_force")
    .unique()
    .on("hidden_profiles")
    .column("user_id")
    .where(sql.ref("ended_at"), "is", null)
    .execute();

  await db.schema
    .createIndex("hidden_profiles_user_idx")
    .on("hidden_profiles")
    .column("user_id")
    .execute();

  await db.schema
    .createIndex("hidden_profiles_item_idx")
    .on("hidden_profiles")
    .column("item_id")
    .execute();
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.schema.dropTable("hidden_profiles").execute();
  await db.schema.dropTable("comment_stops").execute();
  await db.schema.dropTable("terms_agreements").execute();
  await db.schema.dropTable("user_blocks").execute();
  await db.schema.dropTable("moderation_reports").execute();
  await db.schema.dropTable("moderation_decisions").execute();
  await db.schema.dropTable("moderation_items").execute();
  await db.schema.dropTable("comments").execute();
}
