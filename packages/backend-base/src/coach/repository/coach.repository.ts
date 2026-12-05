import type Database from "database/src/models/Database";
import { type ExpressionBuilder, sql } from "kysely";
import type { db } from "../../shared/shared.plugin";
import type { ClassRecurrence } from "../dto/coach.dto";

/** The coach portal's user-writable setup fields (one row per user). */
export interface CoachSettings {
  zoomLink: string;
  affiliatedChurch: string;
  bibleCoach: string;
}

/** A persisted class row as returned to the service layer (dates normalized
 *  to ISO yyyy-mm-dd strings so the JSON contract is stable). `startTime` is a
 *  local 24-hour HH:MM in `timeZone` (an IANA name); both are null until set.
 *  `notetaker` false keeps the class listed without the bot joining it. */
export interface CoachClassRow {
  id: string;
  name: string;
  classDate: string | null;
  recurrence: ClassRecurrence;
  zoomLink: string;
  startTime: string | null;
  timeZone: string | null;
  notetaker: boolean;
  /** The class's recordings page (`/class/<token>`, no sign-in) or null when
   *  the leader turned it off (ThorSPB/notetaker D33). */
  shareUrl: string | null;
}

/** A class recordings page's address for a share token, or null. */
export function classShareUrl(token: string | null | undefined): string | null {
  if (!token) return null;
  const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  return `${base}/class/${token}`;
}

/** Fields a caller may set when creating / updating a class. */
export interface CoachClassInput {
  name: string;
  classDate: string | null;
  recurrence: ClassRecurrence;
  zoomLink: string;
  startTime: string | null;
  timeZone: string | null;
  notetaker: boolean;
}

/** Who a class belongs to: the leader's account (null when an admin scheduled
 *  it before the leader signed up) and roster id (null on rows made before
 *  classes carried it). At least one is set. */
export interface CoachClassOwner {
  userId: string | null;
  coachId: string | null;
}

/** One leader's classes plus who they belong to (admin export shape). */
export interface CoachClassWithOwner extends CoachClassRow, CoachClassOwner {}

/** A roster leader row from coach_leaders. */
export interface AddedLeaderRow {
  id: string;
  /**
   * The dataset slug every overlay keys on, coach_reports.coach_id,
   * coach_notes.coach_id, coach_recording_links.coach_id. Null only for a row
   * added before task 3.1, or one 3.10's backfill has not reached.
   */
  slug: string | null;
  email: string;
  name: string;
  group_name: string;
  coach_name: string;
}

/** A persisted coaching note on a specific session. */
export interface CoachNoteRow {
  id: string;
  coachId: string;
  reportId: string;
  body: string;
  emailed: boolean;
  createdAt: string;
}

/**
 * Persistence for the coach portal's mutable state:
 *   - coach_zoom_links, the leader's single quick meeting link + affiliated
 *     church (one row per user)
 *   - coach_classes   , the leader's registered classes (many rows per user)
 *
 * Reports + trends come from the bundled dataset; these tables are the only
 * user-writable state.
 */
export class CoachRepository {
  constructor(private readonly db: db) {}

  /** Returns the saved setup fields, or null when the user has no row yet. */
  async getSettings(userId: string): Promise<CoachSettings | null> {
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_zoom_links")
      .where("user_id", "=", userId)
      .select(["zoom_link", "affiliated_church", "bible_coach"])
      .executeTakeFirst();

    return row
      ? {
          zoomLink: row.zoom_link,
          affiliatedChurch: row.affiliated_church,
          bibleCoach: row.bible_coach,
        }
      : null;
  }

  /** The saved meeting link for the account whose email matches `email`
   *  (case-insensitive), or "" when there is no matching account or no saved
   *  link. Used to auto-attach a leader's recurring meeting link (where the
   *  Fireflies Notetaker records) as the default recording link on each of
   *  their sessions. */
  async getZoomLinkByEmail(email: string): Promise<string> {
    const target = email.trim().toLowerCase();
    if (!target) return "";
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_zoom_links")
      .innerJoin("user", "user.id", "coach_zoom_links.user_id")
      .where(sql<boolean>`lower("user"."email") = ${target}`)
      .select("coach_zoom_links.zoom_link")
      .executeTakeFirst();
    return row?.zoom_link ?? "";
  }

  /** Upserts the link for a user and returns the stored value. */
  async setZoomLink(userId: string, zoomLink: string): Promise<string> {
    await this.db
      .getOrCreateConnection()
      .insertInto("coach_zoom_links")
      .values({ user_id: userId, zoom_link: zoomLink })
      .onConflict((oc) =>
        oc.column("user_id").doUpdateSet({
          zoom_link: zoomLink,
          updated_at: sql`NOW()`,
        }),
      )
      .execute();

    return zoomLink;
  }

  /** Upserts the affiliated church for a user and returns the stored value. */
  async setAffiliatedChurch(
    userId: string,
    affiliatedChurch: string,
  ): Promise<string> {
    await this.db
      .getOrCreateConnection()
      .insertInto("coach_zoom_links")
      .values({ user_id: userId, affiliated_church: affiliatedChurch })
      .onConflict((oc) =>
        oc.column("user_id").doUpdateSet({
          affiliated_church: affiliatedChurch,
          updated_at: sql`NOW()`,
        }),
      )
      .execute();

    return affiliatedChurch;
  }

  /** Upserts the selected Bible coach for a user and returns the stored value. */
  async setBibleCoach(userId: string, bibleCoach: string): Promise<string> {
    await this.db
      .getOrCreateConnection()
      .insertInto("coach_zoom_links")
      .values({ user_id: userId, bible_coach: bibleCoach })
      .onConflict((oc) =>
        oc.column("user_id").doUpdateSet({
          bible_coach: bibleCoach,
          updated_at: sql`NOW()`,
        }),
      )
      .execute();

    return bibleCoach;
  }

  // ─── Classes (many rows per user) ─────────────────────────────────────────

  /** A `date` column comes back as a JS Date (or a string, depending on the
   *  driver). Normalize either to ISO yyyy-mm-dd, or null. */
  private static toIsoDate(value: Date | string | null): string | null {
    if (value == null) return null;
    // node-postgres parses a DATE as local midnight: read it back in local time.
    // toISOString() (UTC) gave the day before on any server east of UTC.
    if (value instanceof Date) {
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    }
    // Already a string like "2026-07-21" (or an ISO timestamp), keep the day.
    return String(value).slice(0, 10);
  }

  private static readonly CLASS_COLUMNS = [
    "id",
    "name",
    "class_date",
    "recurrence",
    "zoom_link",
    "start_time",
    "time_zone",
    "notetaker",
    "user_id",
    "coach_id",
    "share_token",
  ] as const;

  private static rowToClass(row: {
    id: string;
    name: string;
    class_date: Date | string | null;
    recurrence: string;
    zoom_link: string;
    start_time: string | null;
    time_zone: string | null;
    notetaker: boolean;
    share_token?: string | null;
  }): CoachClassRow {
    return {
      id: row.id,
      name: row.name,
      classDate: CoachRepository.toIsoDate(row.class_date),
      recurrence: row.recurrence as ClassRecurrence,
      zoomLink: row.zoom_link,
      startTime: row.start_time,
      timeZone: row.time_zone,
      notetaker: row.notetaker,
      shareUrl: classShareUrl(row.share_token),
    };
  }

  private static rowToOwnedClass(
    row: Parameters<typeof CoachRepository.rowToClass>[0] & {
      user_id: string | null;
      coach_id: string | null;
    },
  ): CoachClassWithOwner {
    return {
      ...CoachRepository.rowToClass(row),
      userId: row.user_id,
      coachId: row.coach_id,
    };
  }

  private static classValues(input: CoachClassInput) {
    return {
      name: input.name,
      class_date: input.classDate,
      recurrence: input.recurrence,
      zoom_link: input.zoomLink,
      start_time: input.startTime,
      time_zone: input.timeZone,
      notetaker: input.notetaker,
    };
  }

  /** The rows a leader owns: made from their account, or scheduled for their
   *  roster id (by an admin, possibly before they signed up). */
  private static ownedBy(owner: CoachClassOwner) {
    return (eb: ExpressionBuilder<Database, "coach_classes">) =>
      eb.or([
        ...(owner.userId ? [eb("user_id", "=", owner.userId as never)] : []),
        ...(owner.coachId ? [eb("coach_id", "=", owner.coachId)] : []),
      ]);
  }

  /** A leader's classes, most-recently-updated first. */
  async listClasses(owner: CoachClassOwner): Promise<CoachClassRow[]> {
    if (!owner.userId && !owner.coachId) return [];
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_classes")
      .where(CoachRepository.ownedBy(owner))
      .select(CoachRepository.CLASS_COLUMNS)
      .orderBy("updated_at", "desc")
      .execute();
    return rows.map(CoachRepository.rowToClass);
  }

  /** Insert a class for a leader and return the stored row. */
  async createClass(
    owner: CoachClassOwner,
    input: CoachClassInput,
  ): Promise<CoachClassRow> {
    const row = await this.db
      .getOrCreateConnection()
      .insertInto("coach_classes")
      .values({
        user_id: owner.userId as never,
        coach_id: owner.coachId,
        ...CoachRepository.classValues(input),
      })
      .returning(CoachRepository.CLASS_COLUMNS)
      .executeTakeFirstOrThrow();
    return CoachRepository.rowToClass(row);
  }

  /** Update a class. With an owner, only one of theirs; without (an admin),
   *  any. Returns the stored row, or null when no row matches. A leader who
   *  edits a class takes it into their account and roster id (an admin's
   *  class for them, or one made before classes carried the roster id). */
  async updateClass(
    owner: CoachClassOwner | null,
    classId: string,
    input: CoachClassInput,
  ): Promise<CoachClassRow | null> {
    if (owner && !owner.userId && !owner.coachId) return null;
    let query = this.db
      .getOrCreateConnection()
      .updateTable("coach_classes")
      .set({
        ...CoachRepository.classValues(input),
        ...(owner?.userId ? { user_id: owner.userId as never } : {}),
        ...(owner?.coachId ? { coach_id: owner.coachId } : {}),
        updated_at: sql`NOW()`,
      })
      .where("id", "=", classId);
    if (owner) query = query.where(CoachRepository.ownedBy(owner));
    const row = await query
      .returning(CoachRepository.CLASS_COLUMNS)
      .executeTakeFirst();
    return row ? CoachRepository.rowToClass(row) : null;
  }

  /** Delete a class (one of the owner's; any, without an owner). Returns true
   *  when a row was removed. */
  async deleteClass(
    owner: CoachClassOwner | null,
    classId: string,
  ): Promise<boolean> {
    if (owner && !owner.userId && !owner.coachId) return false;
    let query = this.db
      .getOrCreateConnection()
      .deleteFrom("coach_classes")
      .where("id", "=", classId);
    if (owner) query = query.where(CoachRepository.ownedBy(owner));
    const res = await query.executeTakeFirst();
    // Number() rather than a 0n/`> 0n` BigInt comparison: the frontend-next
    // build compiles this file under a tsconfig target below ES2020, which
    // rejects BigInt literals (TS2737). numDeletedRows is a bigint; coerce it.
    return Number(res?.numDeletedRows ?? 0) > 0;
  }

  /** Turn a class's recordings page off (null) or give it a new token (the
   *  old link stops working). With an owner, only one of theirs; without (an
   *  admin), any. null → no such class. */
  async setShareToken(
    owner: CoachClassOwner | null,
    classId: string,
    token: string | null,
  ): Promise<CoachClassRow | null> {
    if (owner && !owner.userId && !owner.coachId) return null;
    let query = this.db
      .getOrCreateConnection()
      .updateTable("coach_classes")
      .set({ share_token: token, updated_at: sql`NOW()` })
      .where("id", "=", classId);
    if (owner) query = query.where(CoachRepository.ownedBy(owner));
    const row = await query
      .returning(CoachRepository.CLASS_COLUMNS)
      .executeTakeFirst();
    return row ? CoachRepository.rowToClass(row) : null;
  }

  /** The account bound to a roster leader, if they have signed in. */
  async leaderUserId(coachId: string): Promise<string | null> {
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_leaders")
      .select("user_id")
      .where((eb) =>
        eb.or([eb("slug", "=", coachId), eb(sql`id::text`, "=", coachId)]),
      )
      .executeTakeFirst();
    return (row?.user_id as string | null | undefined) ?? null;
  }

  /** Every class across all leaders (admin export, notetaker feed). Ordered
   *  by owner then name so the feed is stable. */
  async listAllClasses(): Promise<CoachClassWithOwner[]> {
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_classes")
      .select(CoachRepository.CLASS_COLUMNS)
      .orderBy("coach_id")
      .orderBy("user_id")
      .orderBy("name")
      .execute();
    return rows.map(CoachRepository.rowToOwnedClass);
  }
  // ─── Admin-added leaders ─────────────────────────────────────────────────

  /** Every admin-added leader, for merging into the roster. */
  async listAddedLeaders(): Promise<AddedLeaderRow[]> {
    return this.db
      .getOrCreateConnection()
      .selectFrom("coach_leaders")
      .select(["id", "slug", "email", "name", "group_name", "coach_name"])
      .execute();
  }

  async findAddedLeaderByEmail(email: string): Promise<AddedLeaderRow | null> {
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_leaders")
      .where(sql`lower(email)`, "=", email.trim().toLowerCase())
      .select(["id", "slug", "email", "name", "group_name", "coach_name"])
      .executeTakeFirst();
    return row ?? null;
  }

  async findLeaderBySlug(slug: string): Promise<AddedLeaderRow | null> {
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_leaders")
      .where("slug", "=", slug)
      .select(["id", "slug", "email", "name", "group_name", "coach_name"])
      .executeTakeFirst();
    return row ?? null;
  }

  async addLeader(input: {
    slug: string;
    email: string;
    name: string;
    group: string;
    coachName: string;
    invitedBy: string | null;
  }): Promise<AddedLeaderRow> {
    return this.db
      .getOrCreateConnection()
      .insertInto("coach_leaders")
      .values({
        slug: input.slug,
        email: input.email.trim().toLowerCase(),
        name: input.name,
        group_name: input.group,
        coach_name: input.coachName,
        invited_by: input.invitedBy,
      })
      .returning(["id", "slug", "email", "name", "group_name", "coach_name"])
      .executeTakeFirstOrThrow();
  }

  // ─── Recording links ─────────────────────────────────────────────────────

  /** Recording URLs for a whole coach, keyed by report id (bulk overlay). */
  async getRecordingLinksForCoach(
    coachId: string,
  ): Promise<Record<string, string>> {
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_recording_links")
      .where("coach_id", "=", coachId)
      .select(["report_id", "recording_url"])
      .execute();
    const map: Record<string, string> = {};
    for (const r of rows) map[r.report_id] = r.recording_url;
    return map;
  }

  /** Upserts a session's recording URL and returns the stored value. */
  async setRecordingLink(
    coachId: string,
    reportId: string,
    recordingUrl: string,
  ): Promise<string> {
    await this.db
      .getOrCreateConnection()
      .insertInto("coach_recording_links")
      .values({
        coach_id: coachId,
        report_id: reportId,
        recording_url: recordingUrl,
      })
      .onConflict((oc) =>
        oc.columns(["coach_id", "report_id"]).doUpdateSet({
          recording_url: recordingUrl,
          updated_at: sql`NOW()`,
        }),
      )
      .execute();
    return recordingUrl;
  }

  // ─── Coaching notes ──────────────────────────────────────────────────────

  /** Notes for a coach (optionally one session), newest first. */
  async listNotes(coachId: string, reportId?: string): Promise<CoachNoteRow[]> {
    let q = this.db
      .getOrCreateConnection()
      .selectFrom("coach_notes")
      .where("coach_id", "=", coachId);
    if (reportId) q = q.where("report_id", "=", reportId);
    const rows = await q
      .select(["id", "coach_id", "report_id", "body", "emailed", "created_at"])
      .orderBy("created_at", "desc")
      .execute();
    return rows.map(CoachRepository.toNoteRow);
  }

  /** Insert a note and return it (emailed flag decided by the caller). */
  async addNote(input: {
    coachId: string;
    reportId: string;
    authorUserId: string | null;
    body: string;
    emailed: boolean;
  }): Promise<CoachNoteRow> {
    const row = await this.db
      .getOrCreateConnection()
      .insertInto("coach_notes")
      .values({
        coach_id: input.coachId,
        report_id: input.reportId,
        author_user_id: input.authorUserId,
        body: input.body,
        emailed: input.emailed,
      })
      .returning([
        "id",
        "coach_id",
        "report_id",
        "body",
        "emailed",
        "created_at",
      ])
      .executeTakeFirstOrThrow();
    return CoachRepository.toNoteRow(row);
  }

  private static toNoteRow(row: {
    id: string;
    coach_id: string;
    report_id: string;
    body: string;
    emailed: boolean;
    created_at: Date | string;
  }): CoachNoteRow {
    return {
      id: row.id,
      coachId: row.coach_id,
      reportId: row.report_id,
      body: row.body,
      emailed: row.emailed,
      createdAt:
        row.created_at instanceof Date
          ? row.created_at.toISOString()
          : String(row.created_at),
    };
  }
}
