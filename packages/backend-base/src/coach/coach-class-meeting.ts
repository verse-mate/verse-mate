import type Database from "database/src/models/Database";
import { type Selectable, sql } from "kysely";

import type { db } from "../shared/shared.plugin";
import {
  NOTETAKER_SOURCE,
  NO_TRANSCRIPT,
  shownToAnyone,
} from "./coach-session-state";

/**
 * One report per class meeting across the two recorders (change:
 * notetaker-session-of-record).
 *
 * Copies of one class meeting share a leader (or rotating class), a date and a
 * class (`class_key`). Of them exactly one, the copy of record, has
 * `fallback_of` null; every other copy names it there, waits unretrieved and
 * unscored, and becomes superseded (state `duplicate`) once the copy of record
 * has a report. Nothing here is stored as a decision beyond those columns: each
 * run recomputes the copy of record from them, so a failure, a re-attribution
 * or the switch turned off all end in the same place.
 */

export const PARTIAL_COPY_RATIO = 0.9;

// A copy nobody spoke in ends without a report too, and another copy of the
// meeting (one that did record the class) goes ahead of it
const FAILED_STATES = ["retrieval_failed", "scoring_failed", NO_TRANSCRIPT];
const UNTOUCHABLE_STATES = ["delivered", "delivering"];
const LOOKBACK_DAYS = 120;

const working = (c: Copy) =>
  !FAILED_STATES.includes(c.state) &&
  !(c.coachId === null && c.rotatingClassId !== null && c.leaderCue === "none");

type Row = Selectable<Database["coach_intake_sessions"]>;

export interface Copy {
  id: string;
  source: string;
  coachId: string | null;
  rotatingClassId: number | null;
  classKey: string | null;
  date: string;
  state: string;
  reportId: string | null;
  fallbackOf: string | null;
  duration: number | null;
  observedAt: number;
  supersededFrom: string | null;
  waiting: boolean;
  leaderCue: string | null;
  shown: boolean;
}

const copyOf = (r: Row & { date: string }): Copy => ({
  id: r.source_session_id,
  source: r.source,
  coachId: r.coach_id,
  rotatingClassId: r.rotating_class_id as number | null,
  classKey: r.class_key,
  date: r.date,
  state: r.state,
  reportId: r.report_id as string | null,
  fallbackOf: r.fallback_of,
  duration: r.duration_minutes === null ? null : Number(r.duration_minutes),
  observedAt: new Date(r.observed_at as unknown as string).getTime(),
  supersededFrom: r.superseded_from,
  waiting: r.waiting_until !== null,
  leaderCue: r.leader_cue as string | null,
  shown:
    UNTOUCHABLE_STATES.includes(r.state) ||
    shownToAnyone({
      published: r.published,
      deliveredTo: r.delivered_to,
      attemptedTo: r.attempted_to,
      sendUnconfirmed: r.send_unconfirmed,
    }),
});

function groupKey(c: Copy): string {
  if (!c.classKey || (c.coachId === null && c.rotatingClassId === null))
    return `solo:${c.id}`;
  return `${c.rotatingClassId !== null ? `r${c.rotatingClassId}` : `c${c.coachId}`}|${c.date}|${c.classKey}`;
}

const earlier = (a: Copy, b: Copy) =>
  a.observedAt - b.observedAt || a.id.localeCompare(b.id);

function longerNotetakerCopy(a: Copy, b: Copy): number {
  if (a.duration !== null && b.duration !== null && a.duration !== b.duration)
    return b.duration - a.duration;
  return earlier(a, b);
}

export function isPartial(notetaker: Copy, fireflies: Copy): boolean {
  return (
    notetaker.duration !== null &&
    fireflies.duration !== null &&
    notetaker.duration < PARTIAL_COPY_RATIO * fireflies.duration
  );
}

function preferred(copies: Copy[], live: boolean): Copy | null {
  const reported = copies
    .filter((c) => c.reportId !== null)
    .sort((a, b) => Number(b.shown) - Number(a.shown) || earlier(a, b));
  if (reported.length) return reported[0];
  const notetaker = copies
    .filter((c) => c.source === NOTETAKER_SOURCE)
    .sort(longerNotetakerCopy)[0];
  const fireflies = copies
    .filter((c) => c.source !== NOTETAKER_SOURCE)
    .sort(earlier)[0];
  if (notetaker && fireflies)
    return !live || isPartial(notetaker, fireflies) ? fireflies : notetaker;
  return notetaker ?? fireflies ?? null;
}

async function loadCopies(conn: ReturnType<db["getOrCreateConnection"]>) {
  const rows = await conn
    .selectFrom("coach_intake_sessions")
    .selectAll()
    .select(sql<string>`to_char(session_date, 'YYYY-MM-DD')`.as("date"))
    .where("shadow", "=", false)
    .where("source", "in", ["bot", NOTETAKER_SOURCE])
    .where(
      "session_date",
      ">=",
      sql<Date>`(NOW() - make_interval(days => ${LOOKBACK_DAYS}))::date`,
    )
    .where((eb) =>
      eb.or([
        eb("state", "<>", "duplicate"),
        eb("fallback_of", "is not", null),
      ]),
    )
    .execute();
  const byMeeting = new Map<string, Copy[]>();
  for (const row of rows) {
    const copy = copyOf(row as Row & { date: string });
    const key = groupKey(copy);
    byMeeting.set(key, [...(byMeeting.get(key) ?? []), copy]);
  }
  const groups: Copy[][] = [];
  for (const copies of byMeeting.values()) {
    const notetaker = copies.filter((c) => c.source === NOTETAKER_SOURCE);
    const [firstBot, ...moreBots] = copies
      .filter((c) => c.source !== NOTETAKER_SOURCE)
      .sort(earlier);
    if (notetaker.length === 0) {
      for (const c of copies) groups.push([c]);
      continue;
    }
    groups.push([...notetaker, ...(firstBot ? [firstBot] : [])]);
    for (const c of moreBots) groups.push([c]);
  }
  return groups;
}

const MEETING_LOCK = 7_400_001;

export const lockMeetings = (trx: Parameters<typeof loadCopies>[0]) =>
  sql`SELECT pg_advisory_xact_lock(${MEETING_LOCK})`.execute(trx);

export async function reconcileClassMeetings(
  database: db,
  opts: { live: boolean },
): Promise<number> {
  return database
    .getOrCreateConnection()
    .transaction()
    .execute(async (trx) => {
      await lockMeetings(trx);
      return reconcileWith(trx, opts);
    });
}

async function reconcileWith(
  conn: Parameters<typeof loadCopies>[0],
  opts: { live: boolean },
): Promise<number> {
  if (!opts.live)
    await conn
      .updateTable("coach_intake_sessions")
      .set({ waiting_until: null })
      .where("waiting_until", "is not", null)
      .execute();
  let changed = 0;
  for (const group of await loadCopies(conn)) {
    const anyFireflies = group.some(
      (c) => c.source !== NOTETAKER_SOURCE && working(c),
    );
    const dropped = (c: Copy) =>
      !opts.live &&
      c.source === NOTETAKER_SOURCE &&
      c.reportId === null &&
      anyFireflies;
    const candidates = group.filter((c) => working(c) && !dropped(c));
    const ids = new Set(candidates.map((c) => c.id));
    const standing = candidates.filter(
      (c) => c.fallbackOf === null || !ids.has(c.fallbackOf),
    );
    const head =
      preferred(
        standing.filter((c) => c.reportId !== null),
        opts.live,
      ) ??
      preferred(standing, opts.live) ??
      preferred(candidates, opts.live) ??
      group.filter((c) => c.fallbackOf === null).sort(earlier)[0] ??
      group[0];
    const headReported = head.reportId !== null && working(head);
    const update = (copy: Copy, set: Record<string, unknown>) =>
      conn
        .updateTable("coach_intake_sessions")
        .set({ ...set, updated_at: sql`NOW()` })
        .where("source_session_id", "=", copy.id)
        .execute();
    if (!working(head)) {
      for (const c of group)
        if (c.fallbackOf !== null || c.waiting) {
          await update(c, { fallback_of: null, waiting_until: null });
          changed += 1;
        }
      continue;
    }
    if (head.fallbackOf !== null || head.state === "duplicate") {
      await update(head, {
        fallback_of: null,
        waiting_until: null,
        ...(head.state === "duplicate"
          ? {
              state: head.supersededFrom ?? "observed",
              duplicate_of: null,
              superseded_from: null,
            }
          : {}),
      });
      changed += 1;
    } else if (head.waiting && group.length > 1) {
      await update(head, { waiting_until: null });
      changed += 1;
    }
    for (const other of group) {
      if (other.id === head.id) continue;
      const set: Record<string, unknown> = {};
      if (other.fallbackOf !== head.id) set.fallback_of = head.id;
      if (
        (headReported || dropped(other)) &&
        working(other) &&
        !UNTOUCHABLE_STATES.includes(other.state) &&
        other.state !== "duplicate"
      ) {
        set.state = "duplicate";
        set.superseded_from = other.state;
        set.duplicate_of = head.id;
        set.duplicate_dismissed_at = null;
      } else if (
        !headReported &&
        !dropped(other) &&
        other.state === "duplicate" &&
        other.supersededFrom !== null
      ) {
        set.state = other.supersededFrom ?? "observed";
        set.duplicate_of = null;
        set.superseded_from = null;
      }
      if (Object.keys(set).length === 0) continue;
      await update(other, set);
      changed += 1;
    }
  }
  return changed;
}

export async function tieWaitingCopies(
  database: db,
  deps: {
    holdHours: number;
    linkOf: (sourceSessionId: string) => Promise<string | null>;
    classKeyOf: (session: {
      coachId: string | null;
      rotatingClassId: number | null;
      meetingLink: string | null;
    }) => Promise<string | null>;
  },
): Promise<number> {
  const conn = database.getOrCreateConnection();
  const fresh = await conn
    .selectFrom("coach_intake_sessions")
    .select(["source_session_id", "coach_id", "rotating_class_id"])
    .where("source", "=", "bot")
    .where("shadow", "=", false)
    .where("state", "=", "observed")
    .where("class_key", "is", null)
    .where("fallback_of", "is", null)
    .where("waiting_until", "is", null)
    .where((eb) =>
      eb.or([
        eb("coach_id", "is not", null),
        eb("rotating_class_id", "is not", null),
      ]),
    )
    .execute();
  let waiting = 0;
  for (const s of fresh) {
    let key = await deps.classKeyOf({
      coachId: s.coach_id,
      rotatingClassId: s.rotating_class_id as number | null,
      meetingLink: null,
    });
    if (!key) {
      const link = await deps.linkOf(s.source_session_id).catch(() => null);
      key = await deps.classKeyOf({
        coachId: s.coach_id,
        rotatingClassId: s.rotating_class_id as number | null,
        meetingLink: link,
      });
    }
    if (!key) continue;
    const classId = key.startsWith("class:")
      ? key.slice("class:".length)
      : null;
    const notetakerClass =
      classId !== null &&
      (await conn
        .selectFrom("coach_classes")
        .select("id")
        .where("id", "=", classId)
        .where("notetaker", "=", true)
        .executeTakeFirst()) !== undefined;
    await conn
      .updateTable("coach_intake_sessions")
      .set({
        class_key: key,
        ...(notetakerClass
          ? {
              waiting_until: sql<Date>`LEAST(
                (observed_at AT TIME ZONE 'UTC') + make_interval(secs => ${deps.holdHours * 3600}),
                (date_trunc('month', session_date::timestamp) + interval '1 month') AT TIME ZONE 'America/Chicago'
              )`,
            }
          : {}),
      })
      .where("source_session_id", "=", s.source_session_id)
      .where("class_key", "is", null)
      .execute();
    if (notetakerClass) waiting += 1;
  }
  return waiting;
}

export type SwapRefusal =
  | "unknown-session"
  | "copy-of-record"
  | "notetaker-off"
  | "shown-to-leader";

export async function swapCopyOfRecord(
  database: db,
  sourceSessionId: string,
  opts: { live: boolean },
): Promise<
  { ok: true } | { ok: false; refusal: SwapRefusal; copyOfRecord?: string }
> {
  return database
    .getOrCreateConnection()
    .transaction()
    .execute(async (trx) => {
      await lockMeetings(trx);
      const target = await trx
        .selectFrom("coach_intake_sessions")
        .selectAll()
        .where("source_session_id", "=", sourceSessionId)
        .where("shadow", "=", false)
        .where("source", "in", ["bot", NOTETAKER_SOURCE])
        .forUpdate()
        .executeTakeFirst();
      if (!target?.fallback_of)
        return {
          ok: false,
          refusal: target ? "copy-of-record" : "unknown-session",
          ...(target ? { copyOfRecord: target.source_session_id } : {}),
        } as const;
      if (target.source === NOTETAKER_SOURCE && !opts.live)
        return { ok: false, refusal: "notetaker-off" } as const;
      const record = await trx
        .selectFrom("coach_intake_sessions")
        .selectAll()
        .where("source_session_id", "=", target.fallback_of)
        .forUpdate()
        .executeTakeFirst();
      if (!record) return { ok: false, refusal: "unknown-session" } as const;
      if (
        UNTOUCHABLE_STATES.includes(record.state) ||
        shownToAnyone({
          published: record.published,
          deliveredTo: record.delivered_to,
          attemptedTo: record.attempted_to,
          sendUnconfirmed: record.send_unconfirmed,
        })
      )
        return {
          ok: false,
          refusal: "shown-to-leader",
          copyOfRecord: record.source_session_id,
        } as const;
      await trx
        .updateTable("coach_intake_sessions")
        .set({ fallback_of: target.source_session_id, updated_at: sql`NOW()` })
        .where("fallback_of", "=", record.source_session_id)
        .where("source_session_id", "<>", target.source_session_id)
        .execute();
      await trx
        .updateTable("coach_intake_sessions")
        .set({ fallback_of: target.source_session_id, updated_at: sql`NOW()` })
        .where("source_session_id", "=", record.source_session_id)
        .execute();
      const restored =
        target.state === "duplicate"
          ? target.superseded_from ?? "observed"
          : target.state;
      const state =
        restored === "retrieval_failed"
          ? "observed"
          : restored === "scoring_failed"
            ? "retained"
            : restored;
      await trx
        .updateTable("coach_intake_sessions")
        .set({
          fallback_of: null,
          waiting_until: null,
          state,
          duplicate_of: null,
          superseded_from: null,
          retry_count: 0,
          alerted_at: null,
          updated_at: sql`NOW()`,
        })
        .where("source_session_id", "=", target.source_session_id)
        .execute();
      return { ok: true } as const;
    });
}
