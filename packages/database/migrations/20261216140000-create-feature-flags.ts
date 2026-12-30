import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable("feature_flags")
    .addColumn("key", "text", (col) => col.primaryKey())
    .addColumn("description", "text", (col) => col.notNull().defaultTo(""))
    .addColumn("enabled", "boolean", (col) => col.notNull().defaultTo(false))
    .addColumn("rollout", "smallint", (col) =>
      col.notNull().defaultTo(0).check(sql`rollout >= 0 AND rollout <= 100`),
    )
    .addColumn("updated_by", "uuid", (col) =>
      col.references("user.id").onDelete("set null"),
    )
    .addColumn("created_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addColumn("updated_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .execute();

  await db.schema
    .createTable("feature_flag_overrides")
    .addColumn("flag_key", "text", (col) =>
      col.notNull().references("feature_flags.key").onDelete("cascade"),
    )
    .addColumn("user_id", "uuid", (col) =>
      col.notNull().references("user.id").onDelete("cascade"),
    )
    .addColumn("enabled", "boolean", (col) => col.notNull())
    .addColumn("created_by", "uuid", (col) =>
      col.references("user.id").onDelete("set null"),
    )
    .addColumn("created_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .addPrimaryKeyConstraint("feature_flag_overrides_pkey", [
      "flag_key",
      "user_id",
    ])
    .execute();

  await db.schema
    .createIndex("feature_flag_overrides_user_idx")
    .on("feature_flag_overrides")
    .column("user_id")
    .execute();
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.schema.dropTable("feature_flag_overrides").execute();
  await db.schema.dropTable("feature_flags").execute();
}
