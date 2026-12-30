import { sql } from "kysely";

import type { db } from "../shared/shared.plugin";
import type {
  CoachArchiveService,
  RetainResult,
} from "./coach-archive.service";
import { NOTETAKER_SOURCE, headCopy, retrievable } from "./coach-session-state";

/**
 * Holding, retrying and giving up on a session's recording (change:
 * port-coach-pipeline, tasks 4.9 and 4.9a).
 *
 * A recording is often not ready the moment intake sees the session, so a
 * single failed fetch must not condemn it. Equally, retrying forever hides a
 * genuine problem behind a queue that never drains, so the retry budget is
 * STATED, and running out of it is an event with a name and a visible
 * consequence rather than silence.
 *
 * Two rules hold throughout: no audio-only reports, and no report at all
 * without retained source material. A held session produces nothing.
 */

/**
 * Attempts before a held session becomes a retrieval failure.
 *
 * Stated rather than implicit, because 4.9's hold-and-retry and 4.9a's
 * re-share request are the same mechanism seen from two ends: this number is
 * exactly where one becomes the other.
 */
export const RETRIEVAL_ATTEMPT_LIMIT = 5;

/**
 * How many sessions one tick will work through.
 *
 * The sweep is unbounded work over a growing table, and each item can move
 * gigabytes. A cap keeps one tick's cost predictable; the cron runs every 30
 * minutes, so a backlog still drains.
 */
export const SWEEP_BATCH_LIMIT = 20;

export const SWEEP_TIME_BUDGET_MS = 20 * 60 * 1000;

export interface PendingReshare {
  sourceSessionId: string;
  coachId: string | null;
  title: string;
  sessionDate: string;
  sessionStartedAt: Date | null;
  requestedAt: Date;
  attempts: number;
  asked: boolean;
  parallelRun: boolean;
}

export interface SweepResult {
  attempted: number;
  retained: number;
  held: number;
  failed: number;
}

export class CoachRetrievalService {
  /**
   * @param source whose sessions this sweep fetches. The archive's client
   *        reads one provider, so a sweep must never hand it another's ids: a
   *        notetaker id sent to Fireflies fails every attempt and ends as a
   *        re-share request to a leader about a recording they never made.
   * @param shadow whether the notetaker sessions swept are the shadow's or
   *        the live ones; the bot's are never shadows.
   */
  constructor(
    private readonly db: db,
    private readonly archive: Pick<CoachArchiveService, "retain">,
    private readonly source: "bot" | typeof NOTETAKER_SOURCE = "bot",
    private readonly limit: number = SWEEP_BATCH_LIMIT,
    private readonly shadow: boolean = false,
    private readonly budgetMs: number = SWEEP_TIME_BUDGET_MS,
  ) {}

  /**
   * One pass over sessions still waiting for their material.
   *
   * Deliberately does NOT include `retrieval_failed`: those have exhausted the
   * budget and are waiting on a human, and retrying them would both hide that
   * and hammer a provider that has already said no.
   */
  async sweep(): Promise<SweepResult> {
    const conn = this.db.getOrCreateConnection();
    if (this.source !== NOTETAKER_SOURCE && !this.shadow)
      await this.askLeadersWhoseOtherCopyFailed();
    const due = await conn
      .selectFrom("coach_intake_sessions")
      .select(["source_session_id", "retry_count"])
      .where("source", "=", this.source)
      .where("shadow", "=", this.shadow)
      .where(retrievable)
      .where("state", "in", ["observed", "held"])
      .where((eb) =>
        eb.or([
          eb("coach_id", "is not", null),
          eb("rotating_class_id", "is not", null),
        ]),
      )
      .orderBy("updated_at")
      .orderBy("observed_at")
      // A bounded budget per tick. Without it one slow morning of sessions
      // starves everything behind them, and the tick runs every 30 minutes
      // anyway so the backlog still drains.
      .limit(this.limit)
      .execute();

    const result: SweepResult = {
      attempted: 0,
      retained: 0,
      held: 0,
      failed: 0,
    };

    const started = Date.now();
    for (const session of due) {
      if (result.attempted > 0 && Date.now() - started >= this.budgetMs) break;
      result.attempted += 1;

      // A THROW counts as a failed attempt, exactly like a returned failure.
      // `retain` throws on a provider error and on a storage error, and an
      // uncaught one aborted the whole tick BEFORE incrementing retry_count —
      // so the oldest broken session never reached the attempt limit, never
      // entered `retrieval_failed`, and never raised a re-share request, while
      // every session behind it was starved indefinitely. The escape hatch
      // could not open because the loop never got far enough to open it.
      let outcome: RetainResult;
      try {
        outcome = await this.archive.retain(session.source_session_id);
      } catch (error) {
        console.error(
          `[COACH-RETRIEVAL] ${session.source_session_id} threw:`,
          error,
        );
        outcome = { retained: false, reason: "retrieval-failed" };
      }

      if (outcome.retained) {
        result.retained += 1;
        continue; // the archive has already moved it to `retained`
      }

      const waitsForAllowList =
        this.source === NOTETAKER_SOURCE &&
        this.shadow &&
        outcome.reason === "untrusted-video-host";
      const attempts = session.retry_count + (waitsForAllowList ? 0 : 1);
      const exhausted =
        !waitsForAllowList && attempts >= RETRIEVAL_ATTEMPT_LIMIT;
      // No leader is asked about a notetaker session: the gateway is ours,
      // and the leader's own copy is the bot's. Nor about a Fireflies copy a
      // notetaker copy of its class meeting goes ahead in place of.
      const askLeader =
        exhausted &&
        this.source !== NOTETAKER_SOURCE &&
        !(await this.notetakerCopyBesides(session.source_session_id));
      await conn
        .updateTable("coach_intake_sessions")
        .set({
          retry_count: attempts,
          state: exhausted ? "retrieval_failed" : "held",
          // The pending re-share request is persisted at the moment the budget
          // runs out, so the admin surface has something to show and the
          // operator has something to send (task 6.3b).
          ...(askLeader
            ? { reshare_requested_at: sql`NOW()`, reshare_sent_at: null }
            : {}),
          ...(exhausted && this.source === NOTETAKER_SOURCE
            ? {
                hold_reason: `the notetaker's recording could not be retrieved after ${attempts} attempts (${outcome.reason})`,
              }
            : {}),
          ...(waitsForAllowList
            ? {
                hold_reason:
                  "waiting for the recording's video host to be allowed",
              }
            : {}),
          updated_at: sql`NOW()`,
        })
        .where("source_session_id", "=", session.source_session_id)
        .where("state", "in", ["observed", "held"])
        .where(headCopy)
        .execute();
      if (exhausted) result.failed += 1;
      else result.held += 1;
    }
    return result;
  }

  /**
   * A Fireflies copy that failed while a notetaker copy was going ahead asked
   * no leader. When that notetaker copy ends without a report too, the class
   * meeting has no copy left and the leader is asked after all.
   */
  private async askLeadersWhoseOtherCopyFailed() {
    await sql`
      UPDATE coach_intake_sessions b
      SET reshare_requested_at = NOW(), reshare_sent_at = NULL, updated_at = NOW()
      WHERE b.state = 'retrieval_failed'
        AND b.source = 'bot'
        AND NOT b.shadow
        AND b.reshare_requested_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM coach_intake_sessions n
          WHERE n.source = ${NOTETAKER_SOURCE}
            AND NOT n.shadow
            AND n.state NOT IN ('retrieval_failed', 'scoring_failed')
            AND (n.fallback_of = b.source_session_id OR b.fallback_of = n.source_session_id)
        )
    `.execute(this.db.getOrCreateConnection());
  }

  private async notetakerCopyBesides(sourceSessionId: string) {
    const { rows } = await sql<{ found: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM coach_intake_sessions n, coach_intake_sessions b
        WHERE b.source_session_id = ${sourceSessionId}
          AND n.source = ${NOTETAKER_SOURCE}
          AND NOT n.shadow
          AND n.state NOT IN ('retrieval_failed', 'scoring_failed')
          AND (n.fallback_of = b.source_session_id OR b.fallback_of = n.source_session_id)
      ) AS found
    `.execute(this.db.getOrCreateConnection());
    return rows[0]?.found === true;
  }

  /** Sessions that ran out of retries and whose re-share is still outstanding. */
  async pendingReshares(): Promise<PendingReshare[]> {
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_intake_sessions")
      .select([
        "source_session_id",
        "coach_id",
        "title",
        "retry_count",
        "reshare_requested_at",
        "reshare_sent_at",
        "parallel_run",
        "session_started_at",
      ])
      .select(sql<string>`to_char(session_date, 'YYYY-MM-DD')`.as("date"))
      .where("state", "=", "retrieval_failed")
      .where("source", "<>", NOTETAKER_SOURCE)
      .where("reshare_requested_at", "is not", null)
      .where("reshare_resolved_at", "is", null)
      .orderBy("reshare_requested_at")
      .execute();
    return rows.map((r) => ({
      sourceSessionId: r.source_session_id,
      coachId: r.coach_id,
      title: r.title,
      sessionDate: r.date,
      sessionStartedAt: r.session_started_at,
      requestedAt: new Date(r.reshare_requested_at as unknown as string),
      attempts: r.retry_count,
      asked: r.reshare_sent_at !== null,
      parallelRun: r.parallel_run,
    }));
  }

  /**
   * The way back in. Either trigger clears the failure: an admin marking the
   * request resolved (task 8.5a), or a re-poll observing the recording again.
   *
   * The retry counter RESETS. Leaving it at the limit would make the very next
   * attempt fail the session again, so the re-share would have achieved
   * nothing. Idempotence does the rest: the session keeps its source id, so
   * whatever report it eventually produces upserts on the same natural key and
   * no duplicate appears.
   */
  async resolveReshare(sourceSessionId: string): Promise<boolean> {
    const result = await this.db
      .getOrCreateConnection()
      .updateTable("coach_intake_sessions")
      .set({
        state: "observed",
        retry_count: 0,
        reshare_resolved_at: sql`NOW()`,
        // Cleared alongside the counter. Left set, a session that fails
        // retrieval again could never be asked about a second time.
        reshare_sent_at: null,
        updated_at: sql`NOW()`,
      })
      .where("source_session_id", "=", sourceSessionId)
      .where("state", "=", "retrieval_failed")
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }
}
