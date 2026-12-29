import type Database from "database/src/models/Database";
import { type Expression, type ExpressionBuilder, sql } from "kysely";
import { VISUAL_AIDS_DIMENSION } from "./rubric";

export const SESSION_STATES = [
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
  "no_transcript",
] as const;

export type SessionState = (typeof SESSION_STATES)[number];

/**
 * A session whose recording has no transcript: nobody spoke in it. It is the
 * empty Zoom room the notetaker records when a class does not meet, so it is
 * not a class. The pipeline settles it here instead of scoring it, and it stays
 * here: nothing retries, releases, lists or counts it. A report an earlier
 * pipeline made from such a recording is kept (an admin can still open it by
 * id) but out of every list and aggregate (see CLASS_RECORDED).
 */
export const NO_TRANSCRIPT = "no_transcript" satisfies SessionState;

/** Whether a transcript has nothing anybody said in it. */
export function noSpeech(transcript: ReadonlyArray<{ text: string }>): boolean {
  return transcript.every((line) => line.text.trim() === "");
}

/**
 * A report whose session was a class: not one the pipeline found with no
 * transcript. For queries on `coach_reports`.
 */
export const CLASS_RECORDED = sql<boolean>`NOT EXISTS (
  SELECT 1 FROM coach_intake_sessions nt
  WHERE nt.source_session_id = coach_reports.source_session_id
    AND nt.state = ${NO_TRANSCRIPT}
)`;

export const HOLD_KINDS = [
  "review",
  "reattributed",
  "governance",
  "cold-recall",
  "no-mailer",
  "send-failed",
  "scoring-version",
] as const;

export type HoldKind = (typeof HOLD_KINDS)[number];

const WAITING_ON_A_PERSON: readonly HoldKind[] = [
  "review",
  "governance",
  "cold-recall",
  "no-mailer",
  "scoring-version",
];

export const waitingOnAPersonLast = sql<boolean>`COALESCE(hold_kind IN (${sql.join(
  WAITING_ON_A_PERSON,
)}), false)`;

export const STALE_DELIVERY_CLAIM = sql<Date>`NOW() - interval '15 minutes'`;

type Sessions = ExpressionBuilder<Database, "coach_intake_sessions">;

/**
 * Sessions the VerseMate notetaker recorded. Their ids carry the prefix, so a
 * report row says where it came from without a join.
 *
 * A notetaker session is either a shadow (recorded while COACH_NOTETAKER_LIVE
 * was off, scored only to compare with the Fireflies recording of the same
 * class) or a session of record that takes the recording bot's road.
 *
 * A SHADOW IS NEVER SENT. `shadow` is fixed when the session is recorded, and
 * every predicate below that leads to a leader's inbox excludes it on that
 * column, not on `parallel_run` alone: the cutover clears `parallel_run`, and a
 * shadow session must stay unsendable after it too.
 *
 * `fallback_of` names the copy of the same class meeting that goes ahead in
 * this one's place. A copy with it set waits unretrieved and unscored, and
 * whatever report it already has is kept unsent: only the head copy of a class
 * meeting (`fallback_of` null) is retrieved, scored, released or delivered.
 */
export const NOTETAKER_SOURCE = "notetaker";
export const NOTETAKER_SESSION_PREFIX = "notetaker:";

export const notShadow = (eb: Sessions) => eb("shadow", "=", false);

export const headCopy = (eb: Sessions) => eb("fallback_of", "is", null);

export const notWaiting = (eb: Sessions) =>
  eb.or([
    eb("waiting_until", "is", null),
    eb("waiting_until", "<=", sql<Date>`NOW()`),
  ]);

export const retrievable = (eb: Sessions) =>
  eb.and([headCopy(eb), notWaiting(eb)]);

const CORRECTABLE_STATES: readonly string[] = [
  "scored",
  "delivery_pending",
  "delivery_failed",
];

const RESCORABLE_STATES: readonly string[] = [
  "scored",
  "scoring_failed",
  "delivery_pending",
  "delivery_failed",
  "delivered",
];

export function correctable(state: string): boolean {
  return CORRECTABLE_STATES.includes(state);
}

export function rescorable(state: string): boolean {
  return RESCORABLE_STATES.includes(state);
}

export function shownToAnyone(session: {
  published: boolean;
  deliveredTo: string[];
  attemptedTo: string[];
  sendUnconfirmed: boolean;
}): boolean {
  return (
    session.published ||
    session.sendUnconfirmed ||
    session.deliveredTo.length > 0 ||
    session.attemptedTo.length > 0
  );
}

export const abandonedClaim = (eb: Sessions) =>
  eb.and([
    eb("state", "=", "delivering"),
    eb("updated_at", "<", STALE_DELIVERY_CLAIM),
  ]);

export const awaitingLeaderCue = (eb: Sessions) =>
  eb.and([
    eb("coach_id", "is", null),
    eb("rotating_class_id", "is not", null),
    eb("leader_cue", "is", null),
  ]);

export const scorable = (eb: Sessions) =>
  eb.and([
    eb("state", "=", "retained"),
    headCopy(eb),
    eb.or([eb("coach_id", "is not", null), awaitingLeaderCue(eb)]),
  ]);

const notHeldForItsVersion = (eb: Sessions) =>
  eb.or([
    eb("hold_kind", "is", null),
    eb("hold_kind", "!=", "scoring-version"),
  ]);

export const claimable = (eb: Sessions) =>
  eb.and([
    eb("release_required", "=", false),
    eb("parallel_run", "=", false),
    notShadow(eb),
    headCopy(eb),
    notHeldForItsVersion(eb),
    eb.or([
      eb("state", "in", ["scored", "delivery_pending"]),
      abandonedClaim(eb),
    ]),
  ]);

export const redeliverable = (eb: Sessions) =>
  eb.and([
    eb("report_id", "is not", null),
    eb("parallel_run", "=", false),
    notShadow(eb),
    headCopy(eb),
    notHeldForItsVersion(eb),
    eb.or([eb("state", "=", "delivery_pending"), abandonedClaim(eb)]),
  ]);

export const unsentAfterPublish = (eb: Sessions) =>
  eb.and([
    eb("report_id", "is not", null),
    eb.or([
      eb("state", "=", "delivering"),
      eb.and([eb("state", "=", "scored"), eb("hold_kind", "is", null)]),
    ]),
  ]);

export const releasable = (eb: Sessions) =>
  eb.and([
    notShadow(eb),
    headCopy(eb),
    eb.or([
      eb("state", "=", "scored"),
      eb.and([
        eb("release_required", "=", true),
        eb("state", "in", ["delivery_pending", "delivery_failed"]),
      ]),
    ]),
  ]);

export const requeuable = (eb: Sessions) =>
  eb.and([
    notShadow(eb),
    headCopy(eb),
    eb.or([
      eb("state", "=", "scoring_failed"),
      eb.and([
        eb("state", "=", "delivery_failed"),
        eb("parallel_run", "=", false),
      ]),
    ]),
  ]);

export const SKIPPED_LEADER_IS_GROUP = sql<boolean>`EXISTS (
  SELECT 1 FROM coach_rotating_classes g
  WHERE g.group_email = ANY(coach_intake_sessions.skipped_recipients)
)`;

export const SKIPPED_LEADER_ADDRESS = sql<string | null>`(
  SELECT l.email FROM coach_leaders l
  WHERE l.slug = coach_intake_sessions.coach_id
    AND l.email = ANY(coach_intake_sessions.skipped_recipients)
)`;

export const COLD_RECALL_FEEDBACK = sql<unknown>`(
  SELECT r.body->'feedback' FROM coach_reports r
  WHERE r.id = coach_intake_sessions.report_id
    AND coach_intake_sessions.hold_kind = 'cold-recall'
)`;

// The shadow's sessions are read through its own comparison, never here: an
// admin acting on one from this list could only be refused. A copy waiting
// behind another is not stuck; it is listed by the Duplicates view. A copy
// that ended without a report stays listed after another copy went ahead of
// it, so its failure is not hidden.
export const stuck = (eb: Sessions) =>
  eb.and([
    notShadow(eb),
    // Settled, not stuck: there was no class to report on
    eb("state", "!=", NO_TRANSCRIPT),
    eb.or([
      headCopy(eb),
      eb("state", "in", ["retrieval_failed", "scoring_failed"]),
    ]),
    eb.or([
      eb("state", "in", [
        "scoring_failed",
        "delivery_pending",
        "delivery_failed",
        "upload_failed",
      ]),
      eb.and([
        eb("state", "=", "scored"),
        eb.or([
          eb("hold_kind", "is not", null),
          eb("release_required", "=", true),
          eb("parallel_run", "=", false),
        ]),
      ]),
      eb.and([eb("coach_id", "is", null), eb.not(awaitingLeaderCue(eb))]),
      eb.and([
        eb("source", "=", NOTETAKER_SOURCE),
        eb("state", "=", "retrieval_failed"),
      ]),
      eb.and([
        eb("state", "=", "delivered"),
        eb(SKIPPED_LEADER_ADDRESS, "is not", null),
      ]),
    ]),
  ]);

export const scoringVersionOf = (reportId: Expression<unknown>) => sql<unknown>`(
  SELECT CASE
    WHEN COUNT(DISTINCT s.language_model) FILTER (WHERE s.dimension_n <> ${VISUAL_AIDS_DIMENSION}) = 1
     AND COUNT(DISTINCT s.prompt_version) = 1
     AND COUNT(DISTINCT s.generation_settings) = 1
    THEN jsonb_build_object(
      'languageModel', MIN(s.language_model) FILTER (WHERE s.dimension_n <> ${VISUAL_AIDS_DIMENSION}),
      'promptVersion', MIN(s.prompt_version),
      'settings', MIN(s.generation_settings::text)::jsonb,
      'visionModel', MIN(s.language_model) FILTER (WHERE s.dimension_n = ${VISUAL_AIDS_DIMENSION})
    )
  END
  FROM coach_report_dimension_scores s
  WHERE s.report_id = ${reportId}
)`;

export const scoringVersionLiteral = (version: {
  languageModel: string;
  promptVersion: string;
  settings: unknown;
  visionModel?: string;
}) =>
  sql<unknown>`${JSON.stringify({
    languageModel: version.languageModel,
    promptVersion: version.promptVersion,
    settings: version.settings,
    visionModel: version.visionModel ?? null,
  })}::jsonb`;

export const versionDeliveredToLeader = (
  coachId: Expression<unknown>,
  version: Expression<unknown>,
) => sql<boolean>`EXISTS (
  SELECT 1 FROM coach_intake_sessions delivered
  WHERE delivered.coach_id = ${coachId}
    AND delivered.state = 'delivered'
    AND ${scoringVersionOf(sql.ref("delivered.report_id"))} = ${version}
)`;

export const VERSION_DELIVERED_TO_LEADER = versionDeliveredToLeader(
  sql.ref("coach_intake_sessions.coach_id"),
  scoringVersionOf(sql.ref("coach_intake_sessions.report_id")),
);
