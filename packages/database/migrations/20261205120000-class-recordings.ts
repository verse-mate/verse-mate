import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";
import { refuseToDrop } from "./20261011150000-coach-reports-and-roster";

/**
 * Class recordings for students who missed a class (ThorSPB/notetaker D33).
 *
 * The notetaker records every class it joins. Each Class Setup class gets a
 * page anyone with its link can open, without signing in, listing that
 * class's recordings: `share_token` is the unguessable part of the link (on by
 * default; a leader turns it off with NULL or replaces it). The bot posts the
 * link in the meeting chat.
 *
 * `coach_class_recordings` holds one row per recording the notetaker uploaded
 * to object storage, until it expires (90 days, the notetaker's video
 * retention); the file itself lives at `storage_key`.
 */
const NEW_TOKEN = sql`replace(gen_random_uuid()::text, '-', '')`;

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`SET LOCAL lock_timeout = '5s'`.execute(db);
  await db.schema
    .alterTable("coach_classes")
    .addColumn("share_token", "text", (col) =>
      col.unique().defaultTo(NEW_TOKEN),
    )
    .execute();
  await sql`UPDATE coach_classes SET share_token = ${NEW_TOKEN} WHERE share_token IS NULL`.execute(
    db,
  );
  await db.schema
    .createTable("coach_class_recordings")
    .addColumn("id", "uuid", (col) =>
      col.primaryKey().defaultTo(sql`gen_random_uuid()`),
    )
    .addColumn("class_id", "uuid", (col) =>
      col.notNull().references("coach_classes.id").onDelete("cascade"),
    )
    .addColumn("started_at", "timestamptz", (col) => col.notNull())
    .addColumn("duration_s", "integer")
    .addColumn("size_bytes", "bigint")
    .addColumn("storage_key", "text", (col) => col.notNull().unique())
    // uploading → ready once the notetaker confirms the upload finished.
    .addColumn("status", "text", (col) =>
      col
        .notNull()
        .defaultTo("uploading")
        .check(sql`status IN ('uploading', 'ready')`),
    )
    .addColumn("expires_at", "timestamptz", (col) => col.notNull())
    .addColumn("created_at", "timestamptz", (col) =>
      col.notNull().defaultTo(sql`now()`),
    )
    .execute();
  await db.schema
    .createIndex("coach_class_recordings_class_idx")
    .on("coach_class_recordings")
    .columns(["class_id", "started_at"])
    .execute();
}

export async function down(db: Kysely<Database>): Promise<void> {
  await refuseToDrop(db, "coach_class_recordings");
  await db.schema.dropTable("coach_class_recordings").ifExists().execute();
  await db.schema
    .alterTable("coach_classes")
    .dropColumn("share_token")
    .execute();
}
