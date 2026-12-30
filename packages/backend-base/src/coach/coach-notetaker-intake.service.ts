import { sql } from "kysely";

import type { db } from "../shared/shared.plugin";
import {
  type Attribution,
  attributeSession,
  loadAttributionRoster,
} from "./coach-attribution";
import { coachPipelineLive } from "./coach-cutover";
import {
  hostCoverage,
  pipelineStartFloor,
  rosterJoinDates,
} from "./coach-intake.service";
import { calendarDate } from "./coach-reminder.service";
import { loadRotatingClasses } from "./coach-rotating.service";
import {
  NOTETAKER_SESSION_PREFIX,
  NOTETAKER_SOURCE,
} from "./coach-session-state";
import { botClassKey } from "./coach-upload.service";
import type { FirefliesClient, FirefliesTranscript } from "./fireflies.client";
import type { CoachReportsWriter } from "./repository/coach-reports.repository";

/**
 * Intake for the notetaker's exports.
 *
 * With the live switch off this is the shadow (COACH_NOTETAKER_SHADOW): every
 * class the notetaker exported is recorded as a shadow, attributed by its
 * title exactly as the bot's sessions are, so the two recordings of one class
 * land on the same leader and date. Deliberately slimmer than the bot's poll:
 *
 *   - no watermark: the gateway lists every export at once, and the id dedupe
 *     is what keeps a session from being recorded twice;
 *   - no legacy floor and no duplicate marking: the shadow is compared with
 *     the bot's copy, it never stands in for it;
 *   - COACH_NOTETAKER_SINCE instead, so the backlog is not scored.
 *
 * A shadow row is `parallel_run = true` whatever COACH_PIPELINE_LIVE says and
 * `shadow = true`, which keeps it out of every path to a leader.
 *
 * With the live switch on (COACH_NOTETAKER_LIVE) the session is a session of
 * record: it follows the pipeline switch like a bot session, applies the
 * Fireflies intake's date floor and host-report rule, and takes the class it
 * names (`class_id`) as its class and its leader. It records `shadow = false`
 * for good, so switching live off again never turns it into a shadow.
 */

const PAGE_LIMIT = 50;
const MAX_PAGES_PER_POLL = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface NotetakerPollResult {
  /** Sessions recorded for the first time by this poll. */
  observed: number;
  /** Sessions the gateway listed that intake already had. */
  alreadySeen: number;
  /** Of the newly observed, how many no leader or class matched. */
  unresolved: number;
  /** Sessions before COACH_NOTETAKER_SINCE, left out. */
  beforeSince: number;
  /** Live only: sessions before the date floor Fireflies intake uses. */
  floorSkipped?: number;
}

const CLASS_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class CoachNotetakerIntakeService {
  /**
   * @param since YYYY-MM-DD in America/Chicago, or null for every session.
   * @param live true when the sessions recorded are sessions of record.
   */
  constructor(
    private readonly db: db,
    private readonly notetaker: FirefliesClient,
    private readonly since: string | null = null,
    private readonly live = false,
  ) {}

  private async classOwner(classId: string): Promise<string | null> {
    if (!CLASS_ID.test(classId)) return null;
    const conn = this.db.getOrCreateConnection();
    const row = await conn
      .selectFrom("coach_classes")
      .select(["coach_id", "user_id"])
      .where("id", "=", classId)
      .executeTakeFirst();
    if (!row) return null;
    const bySlug = row.coach_id
      ? await conn
          .selectFrom("coach_leaders")
          .select("slug")
          .where("slug", "=", row.coach_id)
          .where("is_coach", "=", true)
          .executeTakeFirst()
      : undefined;
    if (bySlug?.slug) return bySlug.slug;
    if (!row.user_id) return null;
    const byUser = await conn
      .selectFrom("coach_leaders")
      .select("slug")
      .where("user_id", "=", row.user_id)
      .where("is_coach", "=", true)
      .executeTakeFirst();
    return byUser?.slug ?? null;
  }

  private async attribute(
    t: FirefliesTranscript,
    roster: Awaited<ReturnType<typeof loadAttributionRoster>>,
    rotating: Awaited<ReturnType<typeof loadRotatingClasses>>,
  ): Promise<{ match: Attribution; classKey: string | null }> {
    const byTitle = attributeSession(
      { title: t.title, host_email: null, organizer_email: null },
      roster,
      rotating,
    );
    if (!this.live || !t.classId || byTitle.rotatingClassId !== undefined)
      return { match: byTitle, classKey: null };
    const owner = await this.classOwner(t.classId);
    if (!owner) return { match: byTitle, classKey: null };
    return {
      match: { coachId: owner, matchedBy: "name" },
      classKey: `class:${t.classId}`,
    };
  }

  async poll(): Promise<NotetakerPollResult> {
    const tag = this.live ? "COACH-NOTETAKER" : "COACH-NOTETAKER-SHADOW";
    const listSince = this.since
      ? new Date(Date.parse(`${this.since}T00:00:00Z`) - DAY_MS)
      : null;
    const listed: FirefliesTranscript[] = [];
    for (let page = 0; page < MAX_PAGES_PER_POLL; page += 1) {
      const batch = await this.notetaker.listTranscripts({
        since: listSince,
        limit: PAGE_LIMIT,
        skip: page * PAGE_LIMIT,
      });
      listed.push(...batch);
      if (batch.length < PAGE_LIMIT) break;
      if (page === MAX_PAGES_PER_POLL - 1)
        console.error(
          `[${tag}] page cap reached (${MAX_PAGES_PER_POLL} x ${PAGE_LIMIT}); later exports wait for COACH_NOTETAKER_SINCE to move`,
        );
    }
    const exports = listed.filter((t) =>
      t.id.startsWith(NOTETAKER_SESSION_PREFIX),
    );
    const result: NotetakerPollResult = {
      observed: 0,
      alreadySeen: 0,
      unresolved: 0,
      beforeSince: 0,
      ...(this.live ? { floorSkipped: 0 } : {}),
    };
    if (exports.length === 0) return result;

    const conn = this.db.getOrCreateConnection();
    const known = new Set(
      (
        await conn
          .selectFrom("coach_intake_sessions")
          .select("source_session_id")
          .where(
            "source_session_id",
            "in",
            exports.map((t) => t.id),
          )
          .execute()
      ).map((r) => r.source_session_id),
    );
    result.alreadySeen = exports.filter((t) => known.has(t.id)).length;
    const fresh = exports.filter((t) => !known.has(t.id));
    if (fresh.length === 0) return result;

    const roster = await loadAttributionRoster(this.db);
    const rotating = await loadRotatingClasses(this.db);
    const parallelRun = this.live ? !coachPipelineLive() : true;
    const pipelineStart = this.live ? await pipelineStartFloor(this.db) : "";
    const joined = this.live ? await rosterJoinDates(this.db) : new Map();
    for (const t of fresh) {
      try {
        const started = new Date(t.dateString);
        if (Number.isNaN(started.getTime())) {
          console.error(
            `[${tag}] skipping ${t.id}: unparseable date ${JSON.stringify(t.dateString)}`,
          );
          continue;
        }
        const date = calendarDate(started);
        if (this.since && date < this.since) {
          result.beforeSince += 1;
          continue;
        }
        const { match, classKey } = await this.attribute(t, roster, rotating);
        let duplicateOf: string | null = null;
        if (this.live) {
          const host = await hostCoverage(
            this.db,
            match.coachId
              ? [match.coachId]
              : rotating.find((c) => c.id === match.rotatingClassId)?.leaders ??
                  [],
            date,
          );
          const leaderJoined = match.coachId ? joined.get(match.coachId) : null;
          const floor =
            host.newest ??
            (leaderJoined && leaderJoined > pipelineStart
              ? leaderJoined
              : pipelineStart);
          if (date < floor) {
            result.floorSkipped = (result.floorSkipped ?? 0) + 1;
            continue;
          }
          duplicateOf = parallelRun ? null : host.sameDay;
        }
        const title = (t.title ?? "").replace(/\p{Cc}+/gu, " ").trim();
        const key =
          classKey ??
          (this.live && (match.coachId || match.rotatingClassId !== undefined)
            ? await botClassKey(conn as unknown as CoachReportsWriter, {
                coachId: match.coachId,
                rotatingClassId: match.rotatingClassId ?? null,
                meetingLink: null,
              })
            : null);
        const inserted = await sql`
        INSERT INTO coach_intake_sessions
          (source_session_id, source, coach_id, matched_by, title, host_email,
           session_date, session_started_at, duration_minutes, parallel_run,
           rotating_class_id, class_key, shadow, state, duplicate_of)
        VALUES (
          ${t.id}, ${NOTETAKER_SOURCE}, ${match.coachId}, ${match.matchedBy},
          ${title}, NULL, ${date}::date, ${started.toISOString()}::timestamptz,
          ${t.duration}, ${parallelRun}, ${match.rotatingClassId ?? null},
          ${key}, ${!this.live},
          ${duplicateOf ? "duplicate" : "observed"}, ${duplicateOf}
        )
        ON CONFLICT (source_session_id) DO NOTHING
      `.execute(conn);
        if (Number(inserted.numAffectedRows ?? 0) === 0) continue;
        result.observed += 1;
        if (match.matchedBy === "unresolved") result.unresolved += 1;
      } catch (error) {
        console.error(
          `[${tag}] skipping ${t.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return result;
  }
}
