import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";

/**
 * A notetaker session can be the session of record.
 *
 * `shadow` is fixed when the session is recorded: every notetaker session
 * recorded so far is a shadow and stays one, so turning COACH_NOTETAKER_LIVE
 * on never promotes it. Production runs no notetaker intake until the live
 * switch is set, so no row can be written between this migration and its
 * backfill without the property.
 *
 * The other columns pair the copies of one class meeting: `fallback_of` names
 * the copy that goes ahead when this one waits behind it, `waiting_until`
 * holds a Fireflies copy for the notetaker's, `superseded_from` remembers the
 * state a copy had before it was superseded, `alerted_at` marks the operator
 * alert for a notetaker copy that could not become a report as sent.
 */
export async function up(db: Kysely<Database>): Promise<void> {
  await sql`SET LOCAL lock_timeout = '5s'`.execute(db);
  await sql`ALTER TABLE coach_intake_sessions
    ADD COLUMN shadow boolean NOT NULL DEFAULT false,
    ADD COLUMN fallback_of text,
    ADD COLUMN waiting_until timestamptz,
    ADD COLUMN superseded_from text,
    ADD COLUMN alerted_at timestamptz`.execute(db);
  await sql`UPDATE coach_intake_sessions SET shadow = true WHERE source = 'notetaker'`.execute(
    db,
  );
  await sql`CREATE INDEX coach_intake_sessions_fallback_of_idx ON coach_intake_sessions (fallback_of) WHERE fallback_of IS NOT NULL`.execute(
    db,
  );
}

export async function down(db: Kysely<Database>): Promise<void> {
  const { rows } = await sql<{
    row: string;
  }>`SELECT source_session_id || ' (' || state || ')' AS row FROM coach_intake_sessions WHERE source = 'notetaker' AND shadow = false ORDER BY 1`.execute(
    db,
  );
  if (rows.length > 0)
    throw new Error(
      `coach_intake_sessions has ${rows.length} live notetaker session(s) the shadow-only code would treat as never sent: ${rows.map((r) => r.row).join(", ")}. Mark them as shadows or delete each one with its report and assets, then rerun the down.`,
    );
  await sql`DROP INDEX coach_intake_sessions_fallback_of_idx`.execute(db);
  await sql`ALTER TABLE coach_intake_sessions
    DROP COLUMN shadow,
    DROP COLUMN fallback_of,
    DROP COLUMN waiting_until,
    DROP COLUMN superseded_from,
    DROP COLUMN alerted_at`.execute(db);
}
