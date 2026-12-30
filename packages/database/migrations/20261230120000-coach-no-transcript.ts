import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";

/**
 * A session nobody spoke in is not a class (state `no_transcript`).
 *
 * The notetaker joins every scheduled class meeting, so when a class does not
 * meet it records the empty Zoom room, and the pipeline used to score that
 * recording and publish a 0/100 report ("not assessable from the supplied
 * recording"). The pipeline now settles such a session in `no_transcript`
 * instead, and every list and aggregate leaves out a report an earlier run made
 * from one.
 *
 * `transcript_checked_at` is when the pipeline read the session's transcript to
 * see whether anybody spoke. The sessions reported on before this change have
 * none: the pipeline reads their stored transcripts a few at a time and settles
 * the ones nobody spoke in (CoachPipelineService.settleEarlierEmptyRecordings).
 * That cannot be done here, the transcripts are in object storage, not the
 * database. `no_transcript_from` keeps the state each settled session had, so
 * the down puts every one back where it was. Nothing is deleted.
 */

const STATES = [
  "observed",
  "held",
  "retrieval_failed",
  "retained",
  "scored",
  "delivered",
  "scoring_failed",
  "delivery_pending",
  "delivering",
  "delivery_failed",
  "received",
  "upload_failed",
  "duplicate",
];

const listed = (values: string[]) => sql.join(values.map((v) => sql.lit(v)));

async function allowStates(db: Kysely<Database>, states: string[]) {
  await sql`ALTER TABLE coach_intake_sessions DROP CONSTRAINT coach_intake_sessions_state_check`.execute(
    db,
  );
  await sql`ALTER TABLE coach_intake_sessions ADD CONSTRAINT coach_intake_sessions_state_check CHECK (state IN (${listed(states)}))`.execute(
    db,
  );
}

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`SET LOCAL lock_timeout = '5s'`.execute(db);
  await sql`ALTER TABLE coach_intake_sessions
    ADD COLUMN transcript_checked_at timestamptz,
    ADD COLUMN no_transcript_from text`.execute(db);
  await allowStates(db, [...STATES, "no_transcript"]);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`SET LOCAL lock_timeout = '5s'`.execute(db);
  await sql`UPDATE coach_intake_sessions
    SET state = COALESCE(no_transcript_from, 'retained'), updated_at = NOW()
    WHERE state = 'no_transcript'`.execute(db);
  await allowStates(db, STATES);
  await sql`ALTER TABLE coach_intake_sessions
    DROP COLUMN transcript_checked_at,
    DROP COLUMN no_transcript_from`.execute(db);
}
