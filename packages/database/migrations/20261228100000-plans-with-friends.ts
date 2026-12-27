import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable("plan_groups")
    .addColumn("id", "uuid", (col) =>
      col.primaryKey().defaultTo(sql`gen_random_uuid()`),
    )
    .addColumn("plan_id", "integer", (col) =>
      col.notNull().references("reading_plans.plan_id"),
    )
    .addColumn("start_date", "date", (col) => col.notNull())
    .addColumn("host_id", "uuid", (col) => col.notNull().references("user.id"))
    .addColumn("invite_code", "text", (col) =>
      col.notNull().check(sql`length(invite_code) = 16`),
    )
    .addColumn("created_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addUniqueConstraint("plan_groups_invite_code_key", ["invite_code"])
    .execute();

  await db.schema
    .createIndex("plan_groups_host_idx")
    .on("plan_groups")
    .column("host_id")
    .execute();

  await db.schema
    .createTable("plan_group_members")
    .addColumn("group_id", "uuid", (col) =>
      col.notNull().references("plan_groups.id").onDelete("cascade"),
    )
    .addColumn("user_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    .addColumn("subscription_id", "uuid", (col) =>
      col
        .notNull()
        .references("user_reading_plans.subscription_id")
        .onDelete("cascade"),
    )
    .addColumn("joined_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addColumn("left_at", "timestamptz")
    .addColumn("removed", "boolean", (col) => col.notNull().defaultTo(false))
    .addColumn("removal_seen_at", "timestamptz")
    .addPrimaryKeyConstraint("plan_group_members_pkey", ["group_id", "user_id"])
    .addCheckConstraint(
      "plan_group_members_removed_left",
      sql`not removed or left_at is not null`,
    )
    .execute();

  await db.schema
    .createIndex("plan_group_members_one_group_per_run")
    .unique()
    .on("plan_group_members")
    .column("subscription_id")
    .where(sql.ref("left_at"), "is", null)
    .execute();

  await db.schema
    .createIndex("plan_group_members_run_idx")
    .on("plan_group_members")
    .column("subscription_id")
    .execute();

  await db.schema
    .createIndex("plan_group_members_user_idx")
    .on("plan_group_members")
    .column("user_id")
    .execute();

  await db.schema
    .createTable("plan_group_notices")
    .addColumn("user_id", "uuid", (col) =>
      col.primaryKey().references("user.id").onDelete("cascade"),
    )
    .addColumn("sent_at", "timestamptz", (col) => col.notNull())
    .execute();

  await db.schema
    .alterTable("user_reading_plans")
    .addColumn("counts_from_day", "integer", (col) =>
      col.notNull().defaultTo(1).check(sql`counts_from_day >= 1`),
    )
    .execute();

  await db.schema
    .alterTable("comments")
    .addColumn("group_id", "uuid", (col) =>
      col.notNull().references("plan_groups.id").onDelete("cascade"),
    )
    .addColumn("day_number", "integer", (col) =>
      col.notNull().check(sql`day_number >= 1`),
    )
    .execute();

  await db.schema
    .createIndex("comments_place_idx")
    .on("comments")
    .columns(["group_id", "day_number", "created_at"])
    .execute();

  await db.schema
    .alterTable("device_tokens")
    .addColumn("daily_verse", "boolean", (col) => col.notNull().defaultTo(true))
    .addColumn("friends_activity", "boolean", (col) =>
      col.notNull().defaultTo(false),
    )
    .execute();
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.schema
    .alterTable("device_tokens")
    .dropColumn("friends_activity")
    .dropColumn("daily_verse")
    .execute();
  await db.deleteFrom("comments").execute();
  await db.schema
    .alterTable("comments")
    .dropColumn("day_number")
    .dropColumn("group_id")
    .execute();
  await db.schema
    .alterTable("user_reading_plans")
    .dropColumn("counts_from_day")
    .execute();
  await db.schema.dropTable("plan_group_notices").execute();
  await db.schema.dropTable("plan_group_members").execute();
  await db.schema.dropTable("plan_groups").execute();
}
