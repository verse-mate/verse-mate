import { sql } from "kysely";

import type { db } from "../shared/shared.plugin";
import {
  attributeSession,
  loadAttributionRoster,
  reattributeUnresolved,
} from "./coach-attribution";
import { coachPipelineLive } from "./coach-cutover";
import { REMINDER_TIME_ZONE, calendarDate } from "./coach-reminder.service";
import { loadRotatingClasses } from "./coach-rotating.service";
import type { FirefliesClient, FirefliesTranscript } from "./fireflies.client";

/**
 * Session intake (change: port-coach-pipeline, tasks 4.1, 4.2, 4.8).
 *
 * Polls the recording bot team-wide and records every session it sees, so a
 * bot-covered leader's session arrives WITHOUT the leader emailing anything.
 * That is the point of the port: the email path is dropped (design D6), and
 * intake is the only path left.
 */

/** How many transcripts one page asks for. */
const PAGE_LIMIT = 50;

/**
 * How many pages one poll will walk.
 *
 * A bound rather than "until empty", so a provider that never reports a short
 * page cannot spin forever, but high enough that the first run, which asks for
 * the whole history, actually reads it.
 */
const MAX_PAGES_PER_POLL = 20;

/**
 * How far BEFORE the newest thing we have seen the next poll asks from.
 *
 * A watermark set to the newest observation skips anything that lands a moment
 * later, provider timestamps are not monotonic with arrival. The overlap is
 * what makes a late arrival visible; the processed-id dedupe below is what
 * stops the overlap producing duplicates. The two are a pair: neither is safe
 * alone.
 */
const WATERMARK_OVERLAP_MS = 7 * 24 * 60 * 60 * 1000;

export async function hostCoverage(
  database: db,
  leaders: string[],
  date: string,
): Promise<{ newest: string | null; sameDay: string | null }> {
  if (leaders.length === 0) return { newest: null, sameDay: null };
  const row = await database
    .getOrCreateConnection()
    .selectFrom("coach_reports")
    .select([
      sql<string | null>`to_char(max(session_date), 'YYYY-MM-DD')`.as("newest"),
      sql<
        string | null
      >`min(id) FILTER (WHERE session_date = ${date}::date)`.as("sameDay"),
    ])
    .where("source_session_id", "like", "legacy:%")
    .where("coach_id", "in", leaders)
    .executeTakeFirst();
  return { newest: row?.newest ?? null, sameDay: row?.sameDay ?? null };
}

function chicagoDate(column: string) {
  return sql<
    string | null
  >`to_char(${sql.ref(column)} AT TIME ZONE 'UTC' AT TIME ZONE ${REMINDER_TIME_ZONE}, 'YYYY-MM-DD')`;
}

export async function pipelineStartFloor(database: db): Promise<string> {
  const row = await database
    .getOrCreateConnection()
    .selectFrom("coach_intake_sessions")
    .select(
      sql<string>`to_char(
        (COALESCE(min(observed_at) AT TIME ZONE 'UTC', now())
          - make_interval(secs => ${WATERMARK_OVERLAP_MS / 1000}))
          AT TIME ZONE ${REMINDER_TIME_ZONE},
        'YYYY-MM-DD'
      )`.as("floor"),
    )
    .where("source", "=", "bot")
    .executeTakeFirstOrThrow();
  return row.floor;
}

export async function rosterJoinDates(
  database: db,
): Promise<Map<string, string>> {
  const rows = await database
    .getOrCreateConnection()
    .selectFrom("coach_leaders")
    .select(["slug", chicagoDate("created_at").as("joined")])
    .where("slug", "is not", null)
    .execute();
  return new Map(rows.map((r) => [r.slug as string, r.joined as string]));
}

export interface PollResult {
  /** Sessions recorded for the first time by this poll. */
  observed: number;
  /** Sessions the poll returned that intake already had. */
  alreadySeen: number;
  /** Of the newly observed, how many could not be attributed to a leader. */
  unresolved: number;
  floorSkipped: number;
}

export class CoachIntakeService {
  constructor(
    private readonly db: db,
    private readonly fireflies: FirefliesClient,
  ) {}

  /**
   * The point the next poll asks from: the newest observation less the overlap,
   * or null when intake has never run (ask for everything once).
   *
   * DERIVED, not stored. A stored cursor and the dedupe set can disagree, and
   * when they do the cursor wins and a session is skipped forever.
   */
  async watermark(): Promise<Date | null> {
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_intake_sessions")
      // max(SESSION_DATE), not max(observed_at). The watermark is passed as
      // `fromDate`, which filters the PROVIDER's session date, comparing it
      // against our own insertion timestamp mixed two clocks. A session
      // recorded three weeks ago but first observed today pushed the window to
      // "now minus a week", excluding its still-unobserved neighbours forever.
      .select((eb) => eb.fn.max("session_date").as("newest"))
      .where("source", "=", "bot")
      .executeTakeFirst();
    if (!row?.newest) return null;
    return new Date(new Date(row.newest).getTime() - WATERMARK_OVERLAP_MS);
  }

  async poll(): Promise<PollResult> {
    await reattributeUnresolved(this.db);
    const since = await this.watermark();

    // PAGE until a short page comes back. One 50-row request was all the poll
    // ever made, with no truncation check, so on the FIRST run (which asks for
    // everything) any history past row 50 became permanently unreachable: the
    // next watermark is far narrower than "everything", and nothing would ever
    // ask for that range again.
    const transcripts: FirefliesTranscript[] = [];
    for (let page = 0; page < MAX_PAGES_PER_POLL; page += 1) {
      const batch = await this.fireflies.listTranscripts({
        since,
        limit: PAGE_LIMIT,
        skip: page * PAGE_LIMIT,
      });
      transcripts.push(...batch);
      if (batch.length < PAGE_LIMIT) break;
      if (page === MAX_PAGES_PER_POLL - 1) {
        // Loudly, because the alternative is losing history in silence.
        console.error(
          `[COACH-INTAKE] page cap reached (${MAX_PAGES_PER_POLL} x ${PAGE_LIMIT}); more history may remain unread`,
        );
      }
    }

    if (transcripts.length === 0) {
      return { observed: 0, alreadySeen: 0, unresolved: 0, floorSkipped: 0 };
    }

    const conn = this.db.getOrCreateConnection();
    // Dedupe on the SOURCE SESSION id, never on leader+date: a leader may teach
    // twice on one date, and treating that as a duplicate deletes exactly what
    // the widened reports key (task 2.4) exists to preserve.
    const known = new Set(
      (
        await conn
          .selectFrom("coach_intake_sessions")
          .select("source_session_id")
          .where(
            "source_session_id",
            "in",
            transcripts.map((t) => t.id),
          )
          .execute()
      ).map((r) => r.source_session_id),
    );

    const fresh = transcripts.filter((t) => !known.has(t.id));
    if (fresh.length === 0) {
      return {
        observed: 0,
        alreadySeen: transcripts.length,
        unresolved: 0,
        floorSkipped: 0,
      };
    }

    const roster = await loadAttributionRoster(this.db);
    const rotating = await loadRotatingClasses(this.db);
    const parallelRun = !coachPipelineLive();
    const pipelineStart = await pipelineStartFloor(this.db);
    const joined = await rosterJoinDates(this.db);
    let unresolved = 0;
    let floorSkipped = 0;
    // Counted from what was actually INSERTED, not from what the provider
    // returned: reporting a skipped session as observed would have the log
    // claim a session was ingested when nothing was written for it.
    let observed = 0;

    for (const t of fresh) {
      const started = new Date(t.dateString);
      if (Number.isNaN(started.getTime())) {
        console.error(
          `[COACH-INTAKE] skipping ${t.id}: unparseable date ${JSON.stringify(t.dateString)}`,
        );
        continue;
      }
      const match = attributeSession(t, roster, rotating);
      if (match.matchedBy === "unresolved") unresolved += 1;
      // Strip control characters from the title before it is persisted. It is
      // leader-authored, and it reaches an email SUBJECT line (task 6.3b) and
      // the scoring prompt, a CR/LF in a mail header is an injection
      // primitive, and this is the one boundary the title enters by.
      const title = (t.title ?? "").replace(/\p{Cc}+/gu, " ").trim();
      const date = calendarDate(started);
      const host = await hostCoverage(
        this.db,
        match.coachId
          ? [match.coachId]
          : rotating.find((c) => c.id === match.rotatingClassId)?.leaders ?? [],
        date,
      );
      const leaderJoined = match.coachId ? joined.get(match.coachId) : null;
      const floor =
        host.newest ??
        (leaderJoined && leaderJoined > pipelineStart
          ? leaderJoined
          : pipelineStart);
      if (date < floor) {
        floorSkipped += 1;
        continue;
      }
      const duplicateOf = parallelRun ? null : host.sameDay;
      await sql`
        INSERT INTO coach_intake_sessions
          (source_session_id, coach_id, matched_by, title, host_email,
           session_date, session_started_at, duration_minutes, parallel_run,
           rotating_class_id, state, duplicate_of)
        VALUES (
          ${t.id}, ${match.coachId}, ${match.matchedBy}, ${title},
          NULL, ${date}::date, ${started.toISOString()}::timestamptz,
          ${t.duration}, ${parallelRun}, ${match.rotatingClassId ?? null},
          ${duplicateOf ? "duplicate" : "observed"}, ${duplicateOf}
        )
        -- Belt and braces against two workers polling the same window: the
        -- pre-read above is not a lock.
        ON CONFLICT (source_session_id) DO NOTHING
      `.execute(conn);
      observed += 1;
    }

    return {
      observed,
      alreadySeen: transcripts.length - fresh.length,
      unresolved,
      floorSkipped,
    };
  }
}
