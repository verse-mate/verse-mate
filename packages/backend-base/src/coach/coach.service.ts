import { createHash, randomBytes } from "node:crypto";
import { sql } from "kysely";

import {
  CoachAddressChanged,
  CoachAddressConfirm,
  CoachInvite,
  CoachNote,
  render,
} from "../../../emails";
import { ConflictError, ValidationError } from "../common/errors";
import type { db } from "../shared/shared.plugin";
import { UserService } from "../user/user.service";
import type { Amendment } from "./coach-amend.service";
import {
  REATTRIBUTED_HOLD,
  getLeaderAttribution,
  keywordsInName,
  leaderSlug,
  reattributeSession,
  setLeaderAttribution,
  withLeaderKeywordLock,
} from "./coach-attribution";
import { reconcileClassMeetings } from "./coach-class-meeting";
import {
  ClassRecordingsService,
  type RecordingStorage,
  newShareToken,
} from "./coach-class-recordings.service";
import {
  COACH_REPLY_TO_EMAIL,
  COACH_REPLY_TO_NAME,
  CoachDeliveryService,
  headerText,
  isPlaceholderAddress,
  releaseDeliveredVersions,
} from "./coach-delivery.service";
import {
  coldRecallInFeedback,
  storedEvidence,
} from "./coach-governance.service";
import type { ProgramReport } from "./coach-monthly.service";
import {
  type MeetingResult,
  type NotetakerActivity,
  type NotetakerConnection,
  type NotetakerMeeting,
  notetakerActivity,
  notetakerCreateMeeting,
  notetakerDeleteMeeting,
  notetakerDisconnect,
  notetakerUpdateMeeting,
  notetakerZoom,
  pingNotetaker,
  portalConnectUrl,
  zoomMeetingId,
} from "./coach-notetaker";
import {
  type RetainedKind,
  RetainedMediaService,
} from "./coach-retained-media.service";
import {
  isGroupAddress,
  listRotatingClasses,
  saveRotatingClass,
  setRotatingOnly,
} from "./coach-rotating.service";
import type { ScorecardRating } from "./coach-scorecard";
import {
  COLD_RECALL_FEEDBACK,
  type HoldKind,
  SKIPPED_LEADER_ADDRESS,
  SKIPPED_LEADER_IS_GROUP,
  STALE_DELIVERY_CLAIM,
  releasable,
  requeuable,
  stuck,
} from "./coach-session-state";
import { rowToReport, rowToSummary } from "./coach-store.transform";
import { CoachUploadService, type UploadStorage } from "./coach-upload.service";
import type {
  EditChanges,
  ReportSummaryItem,
  RevisionChanges,
  RevisionPrevious,
} from "./coach.schema";
import { notetakerLiveOn } from "./notetaker-settings";
import { CoachReportsRepository } from "./repository/coach-reports.repository";
import {
  type AddedLeaderRow,
  type CoachClassInput,
  type CoachClassOwner,
  type CoachClassRow,
  type CoachNoteRow,
  CoachRepository,
} from "./repository/coach.repository";
import {
  CLUSTERS,
  DIMENSIONS,
  RUBRIC_MODEL_VERSION,
  STATUS_BANDS,
} from "./rubric";

/** A registered class as returned to the portal. */
export type CoachClass = CoachClassRow;

/** One class in the admin export, the class plus the leader it belongs to. */
export interface AdminCoachClass extends CoachClassRow {
  leader: { id: string | null; name: string; email: string };
}

/** A minimal mailer contract, satisfied by EmailNotificationConsumer. Kept
 *  local + optional so unit tests can construct CoachService without one. */
export const PIPELINE_FAILURES_PAGE = 50;
export const PIPELINE_FAILURES_MAX = 200;
export const NOT_SENT_AFTER_SCORING =
  "scored but never sent: release it to deliver it";

export interface CoachMailer {
  sendEmail(data: {
    subject: string;
    to: { name: string; email: string };
    from?: { name: string; email: string };
    /** Where a reply goes when From must be the authenticated domain (6.3a). */
    replyTo?: { name: string; email: string };
    text: string;
    html?: string;
  }): Promise<CoachSendResult> | CoachSendResult | Promise<void> | void;
}

/** Mirrors the consumer's SendResult, kept local like the mailer contract. */
export interface CoachSendResult {
  delivered: boolean;
  suppressed?: boolean;
  status?: number;
  error?: string;
}

export interface CoachCluster {
  name: string;
  weight: number;
  scorePct: number | null;
  contribution: number;
}

export interface CoachDimension {
  n: number;
  name: string;
  score: number | null;
  /** Coach's per-dimension rationale ("why this score"); may be empty. */
  note?: string;
}

export interface CoachReport {
  id: string;
  date: string;
  dateLabel: string;
  session: string;
  topic: string;
  duration: string;
  attendees: number | null;
  newcomers: number;
  score: number;
  base: number;
  newcomerBonus: number;
  sizeBonus: number;
  status: string;
  statusEmoji: string;
  clusters: CoachCluster[];
  dimensions: CoachDimension[];
  bigIdeas: string[];
  feedback: CoachFeedback;
  /** Ordered PDF-parity sections rendered after Recommendations. Optional so
   *  reports generated before prose/sections export still type-check. */
  sections?: CoachSection[];
  /** Legacy Google Drive links. Present only on backfilled reports (6.4). */
  docUrl?: string;
  pdfUrl?: string;
  /** Admin-editable recording URL, overlaid from coach_recording_links.
   *  Optional so bundled reports (which don't carry one) still type-check. */
  recordingUrl?: string;
  attachedRecordingUrl?: string | null;
  /** Detail-only: VerseMate holds a recording for this session (task 4.5). */
  hasRetainedRecording?: boolean;
  /** Coaching notes on this session, newest first, overlaid from coach_notes.
   *  Rendered on the admin drill-in and read-only on the leader's dashboard. */
  notes?: CoachNoteView[];
}

/** A coaching note as returned to the portal (DB row minus internals). */
export interface CoachNoteView {
  id: string;
  body: string;
  createdAt: string;
  emailed: boolean;
}

/** One fully-written coaching point: a short title plus prose paragraphs.
 *  Emitted directly by the Bible-Coach pipeline (no Google Docs hop). */
export interface CoachFeedbackPoint {
  title: string;
  paragraphs: string[];
}

/** A timestamped moment inside a report section (Key Moment, timeline entry). */
export interface CoachMoment {
  timestamp?: string;
  detail: string;
}

/** A generic, ordered report section, Key Moments, Session Flow Timeline,
 *  Score Composition, per-dimension notes, etc. Any mix of paragraphs,
 *  bullets, and timestamped moments. */
export interface CoachSection {
  title: string;
  paragraphs?: string[];
  bullets?: string[];
  moments?: CoachMoment[];
}

/** Coaching feedback rendered directly on the portal (no Google Docs hop). */
export interface CoachFeedback {
  headline: string;
  strengths: string[];
  improvements: string[];
  recommendations: string[];
  /** Full prose from the pipeline, the expanded (desktop) presentation.
   *  Optional so reports generated before prose export still type-check. */
  overview?: string[];
  strengthsProse?: CoachFeedbackPoint[];
  improvementsProse?: CoachFeedbackPoint[];
  recommendationsProse?: CoachFeedbackPoint[];
}

interface CoachRecord {
  id: string;
  name: string;
  email: string;
  group: string;
  coachName: string;
  isCoach: boolean;
  zoomLink: string;
  reports: CoachReport[];
}

/** Program-wide monthly narrative prose, keyed by YYYY-MM. Generated by the
 *  coaching pipeline (bible-study-coaching/templates/monthly-narrative.js) —
 *  the SAME source the monthly PDF uses, and baked into the dataset so the
 *  portal and the PDF read the same prose. The backend only passes it through. */
export interface CoachMonthlyNarrative {
  executiveSummary: string[];
  trends: string[];
}

// ─── Per-leader monthly summary (full parity with the individual monthly PDF)
// Generated by bible-study-coaching/templates/monthly-narrative.js and baked
// into the dataset; the backend only passes it through. Shapes mirror the
// generator output exactly.

export interface LeaderMonthlyClusterAvg {
  tc: number | null;
  bm: number | null;
  ep: number | null;
  br: number | null;
}
export interface LeaderMonthlyGlanceRow {
  date: string;
  session: string;
  bm: number | null;
  tc: number | null;
  ep: number | null;
  br: number | null;
  composite: number;
  status: string;
}
export interface LeaderMonthlyCluster {
  key: string;
  name: string;
  weight: number;
  avgPct: number | null;
  statusLabel: string;
  strongestDim: { name: string; val: number } | null;
  weakestDim: { name: string; val: number } | null;
  insight: string;
}
export interface LeaderMonthlySessionDetail {
  date: string;
  session: string;
  composite: number;
  status: string;
  dimensions: {
    n: number;
    name: string;
    cluster: string;
    score: number | null;
    note: string;
  }[];
}
export interface LeaderMonthlySummary {
  month: string;
  monthLabel: string;
  priorMonthLabel: string;
  leaderId: string;
  leaderName: string;
  group: string;
  sessionsCount: number;
  composite: number;
  status: { label: string; emoji: string };
  priorComposite: number | null;
  delta: number | null;
  clusterAvg: LeaderMonthlyClusterAvg;
  glance: {
    rows: LeaderMonthlyGlanceRow[];
    avg: {
      bm: number | null;
      tc: number | null;
      ep: number | null;
      br: number | null;
      composite: number;
      status: string;
    };
  };
  trajectory: {
    date: string;
    session: string;
    composite: number;
    status: string;
    delta: number | null;
  }[];
  clusters: LeaderMonthlyCluster[];
  strengths: { text: string; session: string }[];
  growth: { text: string; session: string }[];
  trends: string[];
  conversationGuide: { label: string; q: string }[];
  focus: { clusterName: string; clusterPct: number | null; goals: string[] };
  sessions: LeaderMonthlySessionDetail[];
  profile?: { study?: string; format?: string; groupSize?: string | number };
}

/** What the per-leader monthly-summary endpoints return. */
export interface LeaderMonthlyResponse {
  profile: { id: string; name: string; group: string };
  summary: LeaderMonthlySummary | null;
  /** Months this leader has a summary for, newest first (drives the picker). */
  availableMonths: string[];
}

/** Compact roster row for the admin oversight view. */
export const ADDRESS_CONFIRMATION_DAYS = 7;

export type AddressChangeState =
  | "pending"
  | "expired"
  | "confirmed"
  | "superseded"
  | "refused";

export interface AddressChange {
  newEmail: string;
  state: "pending" | "expired" | "refused";
  reason: string | null;
  requestedAt: string;
  expiresAt: string;
}

const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export function maskAddress(email: string): string {
  const at = email.lastIndexOf("@");
  return `${email.slice(0, 1)}***@${email.slice(at + 1)}`;
}

const requestState = sql<AddressChangeState>`CASE WHEN status = 'pending' AND expires_at <= NOW() THEN 'expired' ELSE status END`;

export interface CoachSummary {
  id: string;
  name: string;
  group: string;
  coachName: string;
  sessionCount: number;
  addressChange?: AddressChange | null;
  latest: {
    date: string;
    dateLabel: string;
    score: number;
    status: string;
    statusEmoji: string;
  } | null;
}

export interface TrendRow {
  date: string;
  dateLabel: string;
  [key: string]: number | string | null;
}

export interface CoachTrends {
  scoreSeries: {
    date: string;
    dateLabel: string;
    session: string;
    score: number;
    status: string;
    reportId: string;
  }[];
  clusterSeries: TrendRow[];
  dimensionSeries: TrendRow[];
  delta: {
    score: number;
    from: number;
    to: number;
    fromLabel: string;
    toLabel: string;
  } | null;
}

/** One leader's row in the monthly cross-leader analysis. */
export interface MonthlyLeader {
  id: string;
  name: string;
  group: string;
  sessions: number;
  avgScore: number | null;
  status: string;
  statusEmoji: string;
  /** 12-dimension averages for the month (null where the dim was never scored)
   * , the heatmap row. */
  dimensions: { n: number; name: string; avg: number | null }[];
  /** Change in average composite vs the leader's prior month, or null. */
  delta: number | null;
}

/** Program-wide + per-leader rollup for one calendar month. Mirrors the
 *  coaching pipeline's monthly summary, computed live from the dataset. */
export interface CoachMonthly {
  month: string; // "2026-07"
  monthLabel: string; // "July 2026"
  program: {
    sessions: number;
    activeLeaders: number;
    newcomers: number;
    avgScore: number | null;
    clusters: { name: string; weight: number; avg: number | null }[];
    delta: number | null;
  };
  leaders: MonthlyLeader[];
  /** Every YYYY-MM month that has at least one report across the program,
   *  newest first. Drives the portal's month picker so only months that were
   *  actually done are offered, empty months are never selectable. */
  availableMonths: string[];
  /** Program-wide narrative prose for this month (Executive Summary + Trends),
   *  or null when the dataset carries none for it. Passed straight through from
   *  the coaching pipeline so the portal and the PDF read the same words. */
  narrative: CoachMonthlyNarrative | null;
  programReport?: ProgramReport;
}

export class CoachService {
  private readonly userService: UserService;
  private readonly coachRepository: CoachRepository;
  /** Report store (change: coach-reports-store), reports now live in the
   *  database rather than the compiled-in dataset. */
  private readonly reportsRepository: CoachReportsRepository;
  /** Retained recordings, minted per session, never listed (task 4.5). */
  private readonly retainedMedia: RetainedMediaService;

  constructor(
    private readonly db: db,
    /** Optional so unit tests can construct without a mailer; when present,
     *  add-leader and add-note send email through it. */
    private readonly notification?: CoachMailer,
  ) {
    this.userService = new UserService(db);
    this.coachRepository = new CoachRepository(db);
    this.reportsRepository = new CoachReportsRepository(db);
    this.retainedMedia = new RetainedMediaService(db);
  }

  /**
   * Mint a short-lived address for one session's retained recording, or null
   * for every refusal alike (task 4.5). Delegates so the plugin stays thin and
   * the authorization lives in one place.
   */
  async mintRetainedUrl(input: {
    reportId: string;
    requesterCoachId: string | null;
    isAdmin: boolean;
    kind: RetainedKind;
  }): Promise<string | null> {
    return this.retainedMedia.mint(input);
  }

  /**
   * Sessions whose recording could not be retrieved and whose re-share request
   * is still outstanding, the admin surface for task 8.5a.
   */
  async listPendingReshares() {
    const { CoachRetrievalService } = await import("./coach-retrieval.service");
    const { CoachArchiveService } = await import("./coach-archive.service");
    const { HttpFirefliesClient } = await import("./fireflies.client");
    // Listing needs no provider call; the client is only constructed because
    // the sweep shares this service.
    return new CoachRetrievalService(
      this.db,
      new CoachArchiveService(this.db, new HttpFirefliesClient()),
    ).pendingReshares();
  }

  async listPipelineFailures(
    page: { limit?: number; offset?: number } = {},
  ): Promise<{
    total: number;
    sessions: Array<{
      sourceSessionId: string;
      coachId: string | null;
      title: string;
      sessionDate: string;
      sessionStartedAt: Date | null;
      state: string;
      attempts: number;
      reportId: string | null;
      reason: string | null;
      holdKind: HoldKind | null;
      coldRecall?: string[];
      action: "release" | "requeue" | "attribute" | null;
      parallelRun: boolean;
      updatedAt: Date;
    }>;
  }> {
    const limit = Math.min(
      Math.max(1, page.limit ?? PIPELINE_FAILURES_PAGE),
      PIPELINE_FAILURES_MAX,
    );
    const offset = Math.max(0, page.offset ?? 0);
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_intake_sessions")
      .select([
        "source_session_id",
        "coach_id",
        "title",
        "state",
        "retry_count",
        "report_id",
        "hold_reason",
        "hold_kind",
        "release_required",
        "parallel_run",
        "session_started_at",
        "updated_at",
        "leader_cue",
        "fallback_of",
      ])
      .select(sql<string>`to_char(session_date, 'YYYY-MM-DD')`.as("date"))
      .select(SKIPPED_LEADER_ADDRESS.as("skipped_leader"))
      .select(SKIPPED_LEADER_IS_GROUP.as("skipped_group"))
      .select(COLD_RECALL_FEEDBACK.as("cold_recall_feedback"))
      .select(sql<string>`count(*) OVER ()`.as("total"))
      .where(stuck)
      .orderBy("updated_at", "desc")
      .orderBy("source_session_id")
      .limit(limit)
      .offset(offset)
      .execute();
    const total =
      rows.length > 0
        ? Number(rows[0].total)
        : offset === 0
          ? 0
          : (await this.listPipelineFailures({ limit: 1 })).total;
    const sessions = rows.map((r) => ({
      sourceSessionId: r.source_session_id,
      coachId: r.coach_id,
      title: r.title,
      sessionDate: r.date,
      sessionStartedAt: r.session_started_at,
      state: r.state,
      attempts: r.retry_count,
      reportId: r.report_id,
      reason:
        r.state === "upload_failed"
          ? r.hold_reason
          : r.coach_id === null
            ? r.leader_cue === "none"
              ? "unattributed: the transcript did not name which of the rotating class's leaders led"
              : "unattributed: no leader matched the session title"
            : r.state === "delivered" && r.skipped_leader
              ? `delivered, but not emailed to ${r.skipped_leader}: ${r.skipped_group ? "a rotating class's group address, not the leader's own" : "placeholder address"}`
              : r.hold_reason ??
                (r.release_required
                  ? REATTRIBUTED_HOLD
                  : r.state === "scored" && !r.parallel_run
                    ? NOT_SENT_AFTER_SCORING
                    : null),
      holdKind: (r.hold_kind ??
        (r.release_required ? "reattributed" : null)) as HoldKind | null,
      ...(r.hold_kind === "cold-recall"
        ? { coldRecall: coldRecallInFeedback(r.cold_recall_feedback) }
        : {}),
      action:
        r.state === "upload_failed" ||
        r.state === "retrieval_failed" ||
        r.fallback_of !== null
          ? null
          : r.coach_id === null
            ? ("attribute" as const)
            : r.parallel_run
              ? r.state === "scoring_failed"
                ? ("requeue" as const)
                : null
              : r.state === "delivered"
                ? null
                : r.state === "scored" || r.release_required
                  ? ("release" as const)
                  : r.state === "delivery_pending"
                    ? null
                    : ("requeue" as const),
      parallelRun: r.parallel_run,
      updatedAt: new Date(r.updated_at as unknown as string),
    }));
    return { total, sessions };
  }

  async releaseHeldReport(reportId: string): Promise<{
    delivered: boolean;
    refusal?: string;
    copyOfRecord?: string;
    violations?: string[];
    coldRecall?: string[];
    skipped?: string[];
  }> {
    if (await this.notetakerShadowReport(reportId))
      return { delivered: false, refusal: "parallel-run-session" };
    const supersededBy = await this.copyOfRecordForReport(reportId);
    if (supersededBy)
      return {
        delivered: false,
        refusal: "superseded",
        copyOfRecord: supersededBy,
      };
    const held = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_intake_sessions")
      .select(["parallel_run", "coach_id"])
      .where("report_id", "=", reportId)
      .where(releasable)
      .executeTakeFirst();
    if (!held) return { delivered: false, refusal: "not-held" };
    if (held.parallel_run)
      return { delivered: false, refusal: "parallel-run-session" };
    if (!this.notification) return { delivered: false, refusal: "no-mailer" };
    await this.db
      .getOrCreateConnection()
      .updateTable("coach_intake_sessions")
      .set({
        release_required: false,
        retry_count: sql`CASE WHEN state = 'delivery_failed' THEN 0 ELSE retry_count END`,
        state: sql`CASE WHEN state = 'delivery_failed' THEN 'delivery_pending' ELSE state END`,
        hold_reason: sql`CASE WHEN hold_kind = 'scoring-version' THEN NULL ELSE hold_reason END`,
        hold_kind: sql`CASE WHEN hold_kind = 'scoring-version' THEN NULL ELSE hold_kind END`,
      })
      .where("report_id", "=", reportId)
      .where(releasable)
      .execute();
    const delivery = new CoachDeliveryService(this.db, this.notification);
    const result = await delivery.deliver({
      reportId,
      evidence: await storedEvidence(this.db, reportId),
    });
    if (result.delivered && held.coach_id)
      await releaseDeliveredVersions(this.db, held.coach_id);
    return {
      delivered: result.delivered,
      ...(result.refusal ? { refusal: result.refusal } : {}),
      ...(result.violations
        ? { violations: result.violations.map((v) => v.rule) }
        : {}),
      ...(result.coldRecall ? { coldRecall: result.coldRecall } : {}),
      ...(result.skipped?.length ? { skipped: result.skipped } : {}),
    };
  }

  /** A notetaker shadow session's report: kept for comparison, never sent. */
  private async notetakerShadowReport(reportId: string): Promise<boolean> {
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_intake_sessions")
      .select("source")
      .where("report_id", "=", reportId)
      .where("shadow", "=", true)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** The copy of record a waiting or superseded copy's report lost to. */
  private async copyOfRecordForReport(
    reportId: string,
  ): Promise<string | null> {
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_intake_sessions")
      .select("fallback_of")
      .where("report_id", "=", reportId)
      .executeTakeFirst();
    return row?.fallback_of ?? null;
  }

  async requeuePipelineFailure(
    sourceSessionId: string,
  ): Promise<boolean | "parallel-run-session" | { supersededBy: string }> {
    const conn = this.db.getOrCreateConnection();
    const parked = await conn
      .selectFrom("coach_intake_sessions")
      .select(["parallel_run", "shadow", "fallback_of"])
      .where("source_session_id", "=", sourceSessionId)
      .where((eb) =>
        eb.or([
          eb("state", "=", "delivery_failed"),
          eb("shadow", "=", true),
          eb("fallback_of", "is not", null),
        ]),
      )
      .executeTakeFirst();
    if (parked?.fallback_of) return { supersededBy: parked.fallback_of };
    if (parked?.parallel_run || parked?.shadow) return "parallel-run-session";
    const requeued = await conn
      .updateTable("coach_intake_sessions")
      .set({
        state: sql`CASE WHEN state = 'scoring_failed' THEN 'retained' ELSE 'delivery_pending' END`,
        retry_count: 0,
        alerted_at: null,
        send_unconfirmed: sql`send_unconfirmed OR cardinality(attempted_to) > 0`,
        attempted_to: sql`ARRAY[]::text[]`,
        hold_reason: null,
        hold_kind: null,
        scoring_batch_id: sql`CASE WHEN scoring_batch_sent_at > NOW() - interval '3 days' THEN scoring_batch_id END`,
        scoring_batch_sent_at: sql`CASE WHEN scoring_batch_sent_at > NOW() - interval '3 days' THEN scoring_batch_sent_at END`,
        updated_at: sql`NOW()`,
      })
      .where("source_session_id", "=", sourceSessionId)
      .where(requeuable)
      .executeTakeFirst();
    return Number(requeued.numUpdatedRows ?? 0) > 0;
  }

  /** Clear a re-share request and return the session to retrieval (4.9a). */
  async resolveReshare(sourceSessionId: string): Promise<boolean> {
    const { CoachRetrievalService } = await import("./coach-retrieval.service");
    const { CoachArchiveService } = await import("./coach-archive.service");
    const { HttpFirefliesClient } = await import("./fireflies.client");
    return new CoachRetrievalService(
      this.db,
      new CoachArchiveService(this.db, new HttpFirefliesClient()),
    ).resolveReshare(sourceSessionId);
  }

  async getLeaderAttribution(slug: string) {
    return getLeaderAttribution(this.db, slug);
  }

  async setLeaderAttribution(
    slug: string,
    input: { titleMatch: string[]; altEmails: string[] },
  ) {
    return setLeaderAttribution(this.db, slug, input);
  }

  async reattributeSession(
    sourceSessionId: string,
    coachId: string,
    expectedCoachId: string | null,
  ) {
    const result = await reattributeSession(
      this.db,
      sourceSessionId,
      coachId,
      expectedCoachId,
    );
    if (result.ok)
      await reconcileClassMeetings(this.db, { live: notetakerLiveOn() });
    return result;
  }

  /** What an admin sees when reviewing a report's dimension scores (5.7). */
  async reviewReport(reportId: string) {
    const { CoachReviewService } = await import("./coach-review.service");
    return new CoachReviewService(this.db).review(reportId);
  }

  /** Correct one dimension of an undelivered report (5.7). */
  async correctDimension(input: {
    reportId: string;
    dimensionN: number;
    score: number | null;
    rationale: string;
    correctedByUserId: string | null;
  }) {
    const { CoachReviewService } = await import("./coach-review.service");
    return new CoachReviewService(this.db).correct(input);
  }

  async setFirstLesson(input: {
    reportId: string;
    firstLesson: boolean;
    score?: number | null;
    rationale?: string;
    bigIdeasReview?: { value: string; rating: ScorecardRating };
    byUserId: string | null;
  }) {
    const { CoachReviewService } = await import("./coach-review.service");
    const result = await new CoachReviewService(this.db).setFirstLesson(input);
    if (result.refusal !== "already-delivered") {
      return {
        applied: result.ok,
        ...(result.refusal ? { refusal: result.refusal } : {}),
        ...(result.ok
          ? {
              firstLesson: result.firstLesson,
              base: result.base,
              score: result.score,
              status: result.status,
            }
          : {}),
      };
    }
    return this.amendReport({
      reportId: input.reportId,
      amendment: {
        firstLesson: input.firstLesson,
        ...(input.firstLesson
          ? {}
          : {
              bigIdeasReview: input.bigIdeasReview,
              dimensions: [
                {
                  n: 9,
                  score: input.score ?? null,
                  rationale: input.rationale ?? "",
                },
              ],
            }),
      },
      byUserId: input.byUserId,
    });
  }

  async editImprovements(input: {
    reportId: string;
    improvements: string[];
    improvementsProse?: Array<{ title: string; paragraphs: string[] }>;
    byUserId: string | null;
  }) {
    const { CoachReviewService } = await import("./coach-review.service");
    const result = await new CoachReviewService(this.db).editImprovements(
      input,
    );
    return {
      applied: result.ok,
      ...(result.refusal ? { refusal: result.refusal } : {}),
      ...(result.coldRecall ? { coldRecall: result.coldRecall } : {}),
    };
  }

  async amendReport(input: {
    reportId: string;
    amendment: Amendment;
    byUserId: string | null;
  }) {
    const { CoachAmendService } = await import("./coach-amend.service");
    return new CoachAmendService(this.db, this.notification ?? null).amend(
      input,
    );
  }

  async sendRevision(reportId: string) {
    if (!this.notification)
      return { sent: false, refusal: "no-mailer" as const };
    return new CoachDeliveryService(this.db, this.notification).sendRevision(
      reportId,
    );
  }

  async requeueRevision(reportId: string): Promise<boolean> {
    const requeued = await this.db
      .getOrCreateConnection()
      .updateTable("coach_report_amendments")
      .set({ attempted_to: sql`ARRAY[]::text[]` })
      .where("report_id", "=", reportId)
      .where("sent_at", "is", null)
      .where(sql<boolean>`cardinality(attempted_to) > 0`)
      .where((eb) =>
        eb.or([
          eb("sending_at", "is", null),
          eb("sending_at", "<", STALE_DELIVERY_CLAIM),
        ]),
      )
      .executeTakeFirst();
    return Number(requeued.numUpdatedRows ?? 0) > 0;
  }

  async listRevisions(reportId: string) {
    const conn = this.db.getOrCreateConnection();
    const rows = await conn
      .selectFrom("coach_report_amendments")
      .leftJoin("user", "user.id", "coach_report_amendments.amended_by")
      .select([
        "coach_report_amendments.revision",
        "coach_report_amendments.previous",
        "coach_report_amendments.changes",
        "user.email as amended_by_email",
        "coach_report_amendments.amended_at",
        "coach_report_amendments.sent_to",
        "coach_report_amendments.skipped_recipients",
        "coach_report_amendments.sent_at",
        "coach_report_amendments.attempted_to",
      ])
      .where("coach_report_amendments.report_id", "=", reportId)
      .orderBy("coach_report_amendments.revision", "desc")
      .execute();
    const edits = await conn
      .selectFrom("coach_report_edits")
      .leftJoin("user", "user.id", "coach_report_edits.edited_by")
      .select([
        "coach_report_edits.id",
        "coach_report_edits.changes",
        "user.email as edited_by_email",
        "coach_report_edits.edited_at",
      ])
      .where("coach_report_edits.report_id", "=", reportId)
      .orderBy("coach_report_edits.id", "desc")
      .execute();
    const timeline = [
      ...rows.map((r) => ({
        kind: "revision" as const,
        revision: r.revision,
        previous: r.previous as RevisionPrevious,
        changes: r.changes as RevisionChanges,
        amendedBy: r.amended_by_email ?? null,
        amendedAt: new Date(r.amended_at as unknown as string),
        sentTo: r.sent_to,
        skipped: r.skipped_recipients,
        sentAt: r.sent_at ? new Date(r.sent_at as unknown as string) : null,
        attemptedTo: r === rows[0] && !r.sent_at ? r.attempted_to : [],
      })),
      ...edits.map((e) => ({
        kind: "edit" as const,
        edit: e.id,
        changes: e.changes as EditChanges,
        editedBy: e.edited_by_email ?? null,
        editedAt: new Date(e.edited_at as unknown as string),
      })),
    ];
    const when = (entry: (typeof timeline)[number]) =>
      entry.kind === "revision" ? entry.amendedAt : entry.editedAt;
    const number = (entry: (typeof timeline)[number]) =>
      entry.kind === "revision" ? entry.revision : entry.edit;
    return timeline.sort(
      (a, b) => when(b).getTime() - when(a).getTime() || number(b) - number(a),
    );
  }

  /** Recording-bot coverage across the roster, the 9.1 gate (4.7). */
  async assessCoverage(windowDays = 30) {
    const { CoachCoverageService } = await import("./coach-coverage.service");
    return new CoachCoverageService(this.db).assess({ windowDays });
  }

  async parallelRunComparison() {
    const { parallelRunComparison } = await import("./coach-parallel-run");
    return parallelRunComparison(this.db);
  }

  async notetakerComparison() {
    const { notetakerComparison } = await import(
      "./coach-notetaker-comparison"
    );
    const { notetakerShadowConfig, notetakerSinceSetting } = await import(
      "./notetaker-exports.client"
    );
    return notetakerComparison(this.db, {
      enabled: notetakerShadowConfig() !== null,
      since: notetakerSinceSetting(),
    });
  }

  async setNotTeaching(
    slug: string,
    attested: boolean,
    adminUserId: string,
  ): Promise<boolean> {
    const { CoachCoverageService } = await import("./coach-coverage.service");
    const coverage = new CoachCoverageService(this.db);
    return attested
      ? coverage.attestNotTeaching(slug, adminUserId)
      : coverage.clearNotTeaching(slug);
  }

  /** Send the re-share request for one pending session (6.3b). */
  async sendReshareRequest(
    sourceSessionId: string,
  ): Promise<import("./coach-reshare.service").ReshareSendResult> {
    const { CoachReshareService } = await import("./coach-reshare.service");
    if (!this.notification) {
      return { sent: false, refusal: "send-failed" as const };
    }
    return new CoachReshareService(this.db, this.notification).send(
      sourceSessionId,
    );
  }

  /** Whether a session has retained material. Mints nothing. */
  async describeRetainedMedia(coachId: string, reportIds: string[]) {
    return this.retainedMedia.describeMany(coachId, reportIds);
  }

  // ─── Publish (ingest) ────────────────────────────────────────────────────

  /**
   * Ingest published reports into the store (change: coach-reports-store).
   *
   * The store is the sole assigner of report identity: an incoming report is
   * matched on the title-free natural key (coach + session date), so a re-title
   * updates the existing row and KEEPS its id, overlay notes/recording links
   * and already-delivered `?s=<id>` links stay valid. The response carries each
   * report's assigned id so the publisher can build links without deriving one.
   *
   * Guards the corpus against a stale writer: when `expectedCounts` names a
   * leader whose claimed total is lower than what the store already holds FOR
   * THAT LEADER, the write is refused rather than allowed to shrink live data.
   *
   * Per leader, not global. Compared against the whole store, one leader's
   * incremental session looked like a corpus of 1 replacing a corpus of N, so
   * every valid incremental write was refused, and the guard is only meaningful
   * per leader anyway, since a write naming one leader says nothing about
   * another's history. A leader absent from `expectedCounts` is not judged.
   */
  async ingestReports(input: {
    reports: Array<{
      coachId: string;
      date: string;
      /** The provider's session identifier, part of the row's natural key. */
      sourceSessionId: string;
      id?: string;
      summary: Record<string, unknown>;
      metrics: Record<string, unknown>;
      body: Record<string, unknown>;
    }>;
    generatedAt?: string | null;
    /**
     * The writer's claimed TOTAL number of reports per leader, keyed by coach
     * id. A leader not named here is not judged by this batch.
     */
    expectedCounts?: Record<string, number> | null;
  }): Promise<{
    accepted: Array<{
      id: string;
      coachId: string;
      date: string;
      created: boolean;
    }>;
    version: string;
    reportCount: number;
  }> {
    for (const [coachId, expected] of Object.entries(
      input.expectedCounts ?? {},
    )) {
      if (typeof expected !== "number") continue;
      const stored = await this.reportsRepository.countForCoach(coachId, {
        includeHeld: true,
      });
      if (expected < stored) {
        throw new ConflictError(
          `Write refused for ${coachId}: the writer reports ${expected} sessions but the store holds ${stored} for that leader, refusing to shrink the live corpus`,
        );
      }
    }

    // Validate the WHOLE batch before writing anything, so a bad report at
    // position k cannot leave reports 1..k-1 committed.
    for (const report of input.reports) {
      if (!report.coachId || !report.date || !report.sourceSessionId) {
        throw new ValidationError(
          "Each report needs a coachId, a date and a sourceSessionId",
        );
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(report.date)) {
        throw new ValidationError(
          `Report date must be yyyy-mm-dd (got "${report.date}" for ${report.coachId})`,
        );
      }
      // The read path serves ReportSchema, which REQUIRES these fields. Without
      // this check a publisher that renames one field gets a 200, and the
      // malformed row then breaks the leader's ENTIRE report list (the array
      // response fails validation as a whole), with no repair endpoint.
      const assembled = {
        ...report.summary,
        ...report.metrics,
        ...report.body,
      } as Record<string, unknown>;
      const missing = CoachService.REQUIRED_REPORT_FIELDS.filter(
        (f) => assembled[f] === undefined,
      );
      if (missing.length > 0) {
        throw new ValidationError(
          `Report ${report.coachId} ${report.date} is missing required field(s): ${missing.join(", ")}`,
        );
      }
    }

    // ONE transaction for the whole batch. Without it a database error at
    // report k left reports 1..k-1 committed AND skipped the provenance bump,
    // so the store held rows that `coach_dataset_meta` did not account for and
    // no caller could tell a partial publish from a complete one. Rolling back
    // also leaves the batch intact for the caller to retry.
    const { accepted, meta } = await this.reportsRepository.transaction(
      async (writer) => {
        const written: Array<{
          id: string;
          coachId: string;
          date: string;
          created: boolean;
        }> = [];
        for (const report of input.reports) {
          written.push(
            await this.reportsRepository.upsert(
              {
                id:
                  report.id ||
                  CoachService.mintReportId(
                    report.coachId,
                    report.date,
                    report.sourceSessionId,
                  ),
                coach_id: report.coachId,
                session_date: report.date,
                source_session_id: report.sourceSessionId,
                legacy_ids: [],
                summary: report.summary ?? {},
                metrics: report.metrics ?? {},
                body: report.body ?? {},
              },
              writer,
            ),
          );
        }
        return {
          accepted: written,
          meta: await this.reportsRepository.bumpMeta(
            input.generatedAt ?? null,
            writer,
          ),
        };
      },
    );

    return {
      accepted,
      version: meta.version,
      reportCount: meta.reportCount,
    };
  }

  /**
   * Fields the read contract (ReportSchema) requires. An ingest that omits any
   * of them is rejected at the write boundary rather than poisoning the read.
   */
  static readonly REQUIRED_REPORT_FIELDS = [
    "dateLabel",
    "session",
    "topic",
    "duration",
    "attendees",
    "newcomers",
    "score",
    "base",
    "newcomerBonus",
    "sizeBonus",
    "status",
    "statusEmoji",
    "clusters",
    "dimensions",
    "bigIdeas",
    "feedback",
    // docUrl / pdfUrl are NOT here: the Drive stage is not ported, so nothing
    // can supply them and requiring them would move the same wall one step
    // earlier, to the write boundary.
  ];

  /**
   * Opaque id for a report the store has not seen before. DETERMINISTIC in the
   * natural key, not random: an id minted freshly on every publish lands in
   * `legacy_ids` each time a retry turns the insert into an update, so the
   * array grows without bound. Derived from the source session id, which is
   * opaque provider output, never the session title, so it carries no title
   * and re-minting for the same session reproduces the same value.
   */
  private static mintReportId(
    coachId: string,
    date: string,
    sourceSessionId: string,
  ): string {
    const digest = createHash("sha256")
      .update(`${coachId}\u0000${date}\u0000${sourceSessionId}`)
      .digest("hex")
      .slice(0, 8);
    return `${coachId}-${date}-${digest}`;
  }

  private static leaderRecord(row: AddedLeaderRow): CoachRecord {
    return {
      id: row.slug ?? row.id,
      name: row.name || CoachService.nameFromEmail(row.email),
      email: row.email,
      group: row.group_name,
      coachName: row.coach_name,
      isCoach: true,
      zoomLink: "",
      reports: [],
    };
  }

  private static nameFromEmail(email: string): string {
    const local = email.split("@")[0] ?? email;
    return (
      local
        .split(/[._-]+/)
        .filter(Boolean)
        .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
        .join(" ") || email
    );
  }

  private async resolveByEmail(email: string): Promise<CoachRecord | null> {
    const row = await this.coachRepository.findAddedLeaderByEmail(email);
    return row ? CoachService.leaderRecord(row) : null;
  }

  private async resolveById(coachId: string): Promise<CoachRecord | null> {
    const row = (await this.coachRepository.listAddedLeaders()).find(
      (r) => (r.slug ?? r.id) === coachId,
    );
    return row ? CoachService.leaderRecord(row) : null;
  }

  private async allRecords(): Promise<CoachRecord[]> {
    return (await this.coachRepository.listAddedLeaders()).map(
      CoachService.leaderRecord,
    );
  }

  uploads(storage?: UploadStorage) {
    return new CoachUploadService(this.db, storage);
  }

  /** Where class recordings live; replaced in tests (ThorSPB/notetaker D33). */
  recordingStorage?: RecordingStorage;

  /** Class recordings: the notetaker's uploads and each class's public page. */
  classRecordings(): ClassRecordingsService {
    return new ClassRecordingsService(this.db, this.recordingStorage);
  }

  async leaderIdFor(userId: string): Promise<string | null> {
    return (await this.recordFor(userId))?.id ?? null;
  }

  private async bindVerifiedAccount(slug: string, email: string) {
    await sql`
      UPDATE coach_leaders l SET user_id = u.id
      FROM "user" u
      WHERE l.slug = ${slug} AND l.user_id IS NULL
        AND lower(u.email) = ${email.trim().toLowerCase()}
        AND u."emailVerified" = true AND u.email_verified_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM coach_leaders b WHERE b.user_id = u.id)
    `.execute(this.db.getOrCreateConnection());
  }

  listRotatingClasses() {
    return listRotatingClasses(this.db);
  }

  saveRotatingClass(
    input: {
      name: string;
      groupEmail: string;
      titleMatch: string[];
      leaders: string[];
    },
    id?: number,
  ) {
    return saveRotatingClass(this.db, input, id);
  }

  setRotatingOnly(slug: string, rotatingOnly: boolean) {
    return setRotatingOnly(this.db, slug, rotatingOnly);
  }

  async updateLeaderEmail(
    slug: string,
    address: string,
    options: { byUserId?: string | null; confirm?: boolean } = {},
  ): Promise<
    | {
        ok: true;
        email: string;
        status: "pending" | "unchanged";
        expiresAt: string | null;
        confirmationSent: boolean;
      }
    | {
        ok: false;
        refusal:
          | "unknown-leader"
          | "taken"
          | "confirm-required"
          | "group-address";
      }
  > {
    const email = address.trim().toLowerCase();
    if (await isGroupAddress(this.db, email))
      return { ok: false, refusal: "group-address" };
    const holder = await this.resolveByEmail(email);
    if (holder && holder.id !== slug) return { ok: false, refusal: "taken" };
    const token = randomBytes(32).toString("base64url");
    const request = await this.db
      .getOrCreateConnection()
      .transaction()
      .execute(async (trx) => {
        const leader = await trx
          .selectFrom("coach_leaders")
          .select(["email", "name", "is_benchmark"])
          .where("slug", "=", slug)
          .forUpdate()
          .executeTakeFirst();
        if (!leader) return { refusal: "unknown-leader" as const };
        if (leader.is_benchmark && options.confirm !== true)
          return { refusal: "confirm-required" as const };
        await trx
          .updateTable("coach_leader_email_requests")
          .set({ status: "superseded", resolved_at: sql`NOW()` })
          .where("slug", "=", slug)
          .where("status", "=", "pending")
          .execute();
        if (leader.email === email)
          return { refusal: null, name: leader.name, expiresAt: null };
        const created = await trx
          .insertInto("coach_leader_email_requests")
          .values({
            slug,
            new_email: email,
            requested_by: options.byUserId ?? null,
            token_hash: tokenHash(token),
            expires_at: sql`NOW() + make_interval(days => ${ADDRESS_CONFIRMATION_DAYS})`,
          })
          .returning("expires_at")
          .executeTakeFirstOrThrow();
        return {
          refusal: null,
          name: leader.name,
          expiresAt: new Date(created.expires_at).toISOString(),
        };
      });
    if (request.refusal) return { ok: false, refusal: request.refusal };
    if (request.expiresAt === null)
      return {
        ok: true,
        email,
        status: "unchanged",
        expiresAt: null,
        confirmationSent: false,
      };
    return {
      ok: true,
      email,
      status: "pending",
      expiresAt: request.expiresAt,
      confirmationSent: await this.sendAddressConfirmation(
        email,
        request.name,
        token,
      ),
    };
  }

  async describeLeaderEmailChange(token: string): Promise<
    | {
        leaderName: string;
        newEmail: string;
        state: "pending";
        expiresAt: string;
      }
    | { state: Exclude<AddressChangeState, "pending">; expiresAt: string }
    | null
  > {
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_leader_email_requests")
      .innerJoin(
        "coach_leaders",
        "coach_leaders.slug",
        "coach_leader_email_requests.slug",
      )
      .select([
        "coach_leaders.name as name",
        "coach_leader_email_requests.new_email as next",
        "coach_leader_email_requests.expires_at as expires_at",
        requestState.as("state"),
      ])
      .where("coach_leader_email_requests.token_hash", "=", tokenHash(token))
      .executeTakeFirst();
    if (!row) return null;
    const expiresAt = new Date(row.expires_at).toISOString();
    if (row.state !== "pending") return { state: row.state, expiresAt };
    return {
      leaderName: row.name,
      newEmail: maskAddress(row.next),
      state: row.state,
      expiresAt,
    };
  }

  async confirmLeaderEmailChange(token: string): Promise<
    | { ok: true; email: string; noticeSent: boolean }
    | {
        ok: false;
        refusal:
          | "invalid-link"
          | "expired"
          | "superseded"
          | "already-confirmed"
          | "taken";
      }
  > {
    const conn = this.db.getOrCreateConnection();
    const hash = tokenHash(token);
    const found = await conn
      .selectFrom("coach_leader_email_requests")
      .select(["id", "slug", "new_email", requestState.as("state"), "refusal"])
      .where("token_hash", "=", hash)
      .executeTakeFirst();
    if (!found) return { ok: false, refusal: "invalid-link" };
    const refused = {
      expired: "expired",
      superseded: "superseded",
      confirmed: "already-confirmed",
      refused: "taken",
    } as const;
    if (found.state !== "pending")
      return { ok: false, refusal: refused[found.state] };
    const holder = await this.resolveByEmail(found.new_email);
    const refuseTaken = async () => {
      await conn
        .updateTable("coach_leader_email_requests")
        .set({ status: "refused", refusal: "taken", resolved_at: sql`NOW()` })
        .where("id", "=", found.id)
        .where("status", "=", "pending")
        .execute();
      return { ok: false as const, refusal: "taken" as const };
    };
    if (holder && holder.id !== found.slug) return refuseTaken();
    if (await isGroupAddress(this.db, found.new_email)) return refuseTaken();
    const change = await conn
      .transaction()
      .execute(async (trx) => {
        const leader = await trx
          .selectFrom("coach_leaders")
          .select(["email", "name"])
          .where("slug", "=", found.slug)
          .forUpdate()
          .executeTakeFirst();
        if (!leader) return { refusal: "invalid-link" as const };
        const request = await trx
          .selectFrom("coach_leader_email_requests")
          .select([
            "slug",
            "new_email",
            "requested_by",
            requestState.as("state"),
          ])
          .where("id", "=", found.id)
          .forUpdate()
          .executeTakeFirstOrThrow();
        if (request.state !== "pending")
          return { refusal: refused[request.state] };
        await trx
          .updateTable("coach_leaders")
          .set({ email: request.new_email, user_id: null })
          .where("slug", "=", request.slug)
          .execute();
        await sql`
          UPDATE coach_leaders l SET user_id = u.id
          FROM "user" u
          WHERE l.slug = ${request.slug}
            AND lower(u.email) = ${request.new_email}
            AND u."emailVerified" = true AND u.email_verified_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM coach_leaders b WHERE b.user_id = u.id)
        `.execute(trx);
        if (leader.email !== request.new_email)
          await trx
            .insertInto("coach_leader_email_changes")
            .values({
              slug: request.slug,
              previous_email: leader.email,
              new_email: request.new_email,
              changed_by: request.requested_by,
            })
            .execute();
        await trx
          .updateTable("coach_leader_email_requests")
          .set({ status: "confirmed", resolved_at: sql`NOW()` })
          .where("id", "=", found.id)
          .execute();
        return {
          refusal: null,
          previous: leader.email === request.new_email ? null : leader.email,
          name: leader.name,
        };
      })
      .catch((error: unknown) => {
        if ((error as { code?: string }).code !== "23505") throw error;
        return { refusal: "taken" as const };
      });
    if (change.refusal === "taken") return refuseTaken();
    if (change.refusal) return { ok: false, refusal: change.refusal };
    const noticeSent = change.previous
      ? await this.sendAddressChangedNotice(change.previous, change.name)
      : false;
    return { ok: true, email: found.new_email, noticeSent };
  }

  private async addressChanges(): Promise<Map<string, AddressChange>> {
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_leader_email_requests")
      .distinctOn("slug")
      .select([
        "slug",
        "new_email",
        "refusal",
        "created_at",
        "expires_at",
        requestState.as("state"),
      ])
      .orderBy("slug")
      .orderBy("id", "desc")
      .execute();
    return new Map(
      rows
        .flatMap((r) =>
          r.state === "confirmed" || r.state === "superseded"
            ? []
            : [{ ...r, state: r.state }],
        )
        .map((r) => [
          r.slug,
          {
            newEmail: r.new_email,
            state: r.state,
            reason: r.refusal,
            requestedAt: new Date(r.created_at).toISOString(),
            expiresAt: new Date(r.expires_at).toISOString(),
          },
        ]),
    );
  }

  private async sendAddressConfirmation(
    email: string,
    name: string,
    token: string,
  ): Promise<boolean> {
    if (!this.notification || isPlaceholderAddress(email)) return false;
    const confirmUrl = `${process.env.APP_URL ?? ""}/coach/confirm-address#token=${token}`;
    try {
      const sent = (await this.notification.sendEmail({
        to: { email, name },
        replyTo: { name: COACH_REPLY_TO_NAME, email: COACH_REPLY_TO_EMAIL },
        subject: "Confirm your VerseMate coaching address",
        text: `A program admin asked for your VerseMate coaching reports to be sent to this address. Nothing changes until you confirm it: ${confirmUrl} . The link works once and expires in ${ADDRESS_CONFIRMATION_DAYS} days. If you did not expect this, ignore it, or write to ${COACH_REPLY_TO_EMAIL}.`,
        html: render(
          CoachAddressConfirm({
            name,
            confirmUrl,
            days: ADDRESS_CONFIRMATION_DAYS,
            replyTo: COACH_REPLY_TO_EMAIL,
          }),
        ),
      })) as CoachSendResult | undefined;
      return sent?.delivered === true;
    } catch (err) {
      console.log("[CoachService] address confirmation failed:", err);
      return false;
    }
  }

  private async sendAddressChangedNotice(
    previous: string,
    name: string,
  ): Promise<boolean> {
    if (!this.notification || isPlaceholderAddress(previous)) return false;
    try {
      const sent = (await this.notification.sendEmail({
        to: { email: previous, name },
        replyTo: { name: COACH_REPLY_TO_NAME, email: COACH_REPLY_TO_EMAIL },
        subject: "Your VerseMate coaching address was changed",
        text: `A program admin changed the email address your VerseMate coaching reports and sign-in use. From now on they use the new address, not this one. If you did not expect this, reply to this email or write to ${COACH_REPLY_TO_EMAIL}.`,
        html: render(
          CoachAddressChanged({ name, replyTo: COACH_REPLY_TO_EMAIL }),
        ),
      })) as CoachSendResult | undefined;
      return sent?.delivered === true;
    } catch (err) {
      console.log("[CoachService] address change notice failed:", err);
      return false;
    }
  }

  /** Overlay admin-editable state (recording link + notes) onto a coach's
   *  reports. */
  private async overlayReports(
    coachId: string,
    reports: CoachReport[],
    fallbackRecordingUrl = "",
  ): Promise<CoachReport[]> {
    if (reports.length === 0) return [];
    const [recMap, noteRows] = await Promise.all([
      this.coachRepository.getRecordingLinksForCoach(coachId),
      this.coachRepository.listNotes(coachId),
    ]);
    const notesByReport = new Map<string, CoachNoteRow[]>();
    for (const n of noteRows) {
      const list = notesByReport.get(n.reportId) ?? [];
      list.push(n);
      notesByReport.set(n.reportId, list);
    }
    return reports.map((r) => {
      const explicit = recMap[r.id];
      const recordingUrl =
        explicit !== undefined
          ? explicit
          : r.recordingUrl || fallbackRecordingUrl || "";
      return {
        ...r,
        recordingUrl,
        attachedRecordingUrl: explicit ? explicit : null,
        notes: (notesByReport.get(r.id) ?? []).map(CoachService.toNoteView),
      };
    });
  }

  private static toNoteView(row: CoachNoteRow): CoachNoteView {
    return {
      id: row.id,
      body: row.body,
      createdAt: row.createdAt,
      emailed: row.emailed,
    };
  }

  /** The account's first + last name, or null when it has none. */
  private async accountNameFor(userId: string): Promise<string | null> {
    const user = await this.userService.findOne(userId).catch(() => null);
    const name = [user?.firstName, user?.lastName]
      .filter((x): x is string => Boolean(x?.trim()))
      .join(" ")
      .trim();
    return name || null;
  }

  private async emailFor(userId: string): Promise<string | null> {
    const user = await this.userService.findOne(userId);
    if (!user?.email || user.emailVerified !== true) return null;
    return user.email.trim().toLowerCase();
  }

  /** Resolve the signed-in user to their coaching record, or null if the
   *  account is not in the roster (authenticated but not a coach). */
  private async recordFor(userId: string): Promise<CoachRecord | null> {
    const email = await this.emailFor(userId);
    if (!email) return null;
    const conn = this.db.getOrCreateConnection();
    const boundRecord = async () => {
      const bound = await conn
        .selectFrom("coach_leaders")
        .select(["slug", "id"])
        .where("user_id", "=", userId as never)
        .executeTakeFirst();
      return bound ? this.resolveById(bound.slug ?? String(bound.id)) : null;
    };
    const bound = await boundRecord();
    if (bound) return bound;
    const claimed = await sql<{ slug: string | null; id: string }>`
      UPDATE coach_leaders SET user_id = ${userId}
      WHERE lower(email) = ${email} AND user_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM coach_leaders b WHERE b.user_id = ${userId})
        AND (SELECT count(*) FROM coach_leaders c WHERE lower(c.email) = ${email}) = 1
        AND EXISTS (SELECT 1 FROM "user" f WHERE f.id = ${userId} AND f.email_verified_at IS NOT NULL)
      RETURNING slug, id
    `
      .execute(conn)
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === "23505") return { rows: [] };
        throw error;
      });
    const row = claimed.rows[0];
    return row ? this.resolveById(row.slug ?? String(row.id)) : boundRecord();
  }

  async needsEmailConfirmation(userId: string): Promise<boolean> {
    const user = await this.db
      .getOrCreateConnection()
      .selectFrom("user")
      .select(["email", "email_verified_at"])
      .where("id", "=", userId as never)
      .executeTakeFirst();
    return Boolean(user?.email) && !user?.email_verified_at;
  }

  async isCoach(userId: string): Promise<boolean> {
    return (await this.recordFor(userId)) !== null;
  }

  /** True when the signed-in user is a program admin (oversight over every
   *  leader). Admins need not be coachees. */
  async isAdmin(userId: string): Promise<boolean> {
    const email = await this.emailFor(userId);
    if (!email) return false;
    const conn = this.db.getOrCreateConnection();
    const bound = async () =>
      (await conn
        .selectFrom("coach_admins")
        .select("email")
        .where("user_id", "=", userId as never)
        .executeTakeFirst()) !== undefined;
    if (await bound()) return true;
    const claimed = await sql`
      UPDATE coach_admins SET user_id = ${userId}
      WHERE lower(email) = ${email} AND user_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM coach_admins b WHERE b.user_id = ${userId})
        AND EXISTS (SELECT 1 FROM "user" f WHERE f.id = ${userId} AND f.email_verified_at IS NOT NULL)
      RETURNING email
    `
      .execute(conn)
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === "23505") return { rows: [] };
        throw error;
      });
    return claimed.rows.length > 0 || bound();
  }

  async getMe(userId: string) {
    const email = await this.emailFor(userId);
    if (!email) return null;

    const record = await this.recordFor(userId);
    const admin = await this.isAdmin(userId);
    if (!record && !admin) return null;

    // Church + Bible-coach settings apply to any portal member (coachee OR
    // admin), so fetch the stored row for admins too, not just coachees.
    const stored =
      record || admin ? await this.coachRepository.getSettings(userId) : null;
    return {
      isCoach: !!record,
      isAdmin: admin,
      profile: record
        ? {
            id: record.id,
            name: record.name,
            email: record.email,
            group: record.group,
            coachName: record.coachName,
          }
        : null,
      zoomLink: stored?.zoomLink ?? record?.zoomLink ?? "",
      affiliatedChurch: stored?.affiliatedChurch ?? "",
      bibleCoach: stored?.bibleCoach ?? "",
      model: RUBRIC_MODEL_VERSION,
      clusters: CLUSTERS.map((c) => ({ ...c })),
      statusBands: STATUS_BANDS.map((b) => ({ ...b })),
    };
  }

  private static newestFirst<T extends { date?: unknown }>(list: T[]): T[] {
    return list.sort((a, b) =>
      String(a.date) < String(b.date)
        ? 1
        : String(a.date) > String(b.date)
          ? -1
          : 0,
    );
  }

  private async reportsFor(
    record: CoachRecord,
    audience: "leader" | "admin",
  ): Promise<CoachReport[]> {
    const rows = await this.reportsRepository.listFullReports(record.id, {
      includeHeld: audience === "admin",
    });
    return rows.map(
      (d) =>
        rowToReport({
          id: d.id,
          session_date: d.date,
          summary: d.summary,
          metrics: d.metrics,
          body: d.body,
        }) as unknown as CoachReport,
    );
  }

  private async recordsWithStoreReports(): Promise<CoachRecord[]> {
    const records = await this.allRecords();
    const rows = await this.reportsRepository.listAllMetrics();
    const byCoach = new Map<string, CoachReport[]>();
    for (const r of rows) {
      const report = rowToReport({
        id: r.id,
        session_date: r.date,
        summary: r.summary,
        metrics: r.metrics,
        body: {},
      }) as unknown as CoachReport;
      const list = byCoach.get(r.coachId) ?? [];
      list.push(report);
      byCoach.set(r.coachId, list);
    }
    return records.map((r) => ({
      ...r,
      reports: CoachService.newestFirst(byCoach.get(r.id) ?? []),
    }));
  }

  async getReportSummaries(
    coachId: string,
    opts: { limit?: number; offset?: number } = {},
    audience: "leader" | "admin" = "leader",
  ): Promise<{
    items: ReportSummaryItem[];
    total: number;
    streakWeeks: number;
    quarterSessions: number;
  }> {
    const includeHeld = audience === "admin";
    const dates = (
      await this.reportsRepository.listSessionDates(coachId, {
        includeHeld: false,
      })
    ).map((r) => r.date);
    const aggregates = {
      streakWeeks: CoachService.streakWeeks(dates),
      quarterSessions: CoachService.quarterSessions(dates),
    };
    const page = await this.storedSummaryPage(coachId, opts, includeHeld);
    const items =
      audience === "admin"
        ? await this.withRecordingFields(coachId, page.items)
        : page.items;
    return { items, total: page.total, ...aggregates };
  }

  private async storedSummaryPage(
    coachId: string,
    opts: { limit?: number; offset?: number },
    includeHeld: boolean,
  ): Promise<{ items: ReportSummaryItem[]; total: number }> {
    const total = await this.reportsRepository.countForCoach(coachId, {
      includeHeld,
    });
    if (total === 0) return { items: [], total: 0 };
    const rows = await this.reportsRepository.listSummaries(coachId, {
      ...opts,
      includeHeld,
    });
    return {
      items: rows.map(
        (r) =>
          ({
            ...rowToSummary({
              id: r.id,
              session_date: r.date,
              summary: r.summary,
            }),
            ...(includeHeld ? { held: r.held === true } : {}),
          }) as ReportSummaryItem,
      ),
      total,
    };
  }

  private async withRecordingFields(
    coachId: string,
    items: ReportSummaryItem[],
  ): Promise<ReportSummaryItem[]> {
    if (items.length === 0) return items;
    const [links, media] = await Promise.all([
      this.coachRepository.getRecordingLinksForCoach(coachId),
      this.describeRetainedMedia(
        coachId,
        items.map((i) => String(i.id)),
      ),
    ]);
    return items.map((i) => {
      const id = String(i.id);
      return {
        ...i,
        hasRetainedRecording: media.get(id)?.hasRetainedRecording ?? false,
        attachedRecordingUrl: links[id] ? links[id] : null,
      };
    });
  }

  private static weekOf(iso: string): number {
    const [y, m, d] = iso.split("-").map(Number);
    const day = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
    return day.getTime() - ((day.getUTCDay() + 6) % 7) * CoachService.DAY_MS;
  }

  private static readonly DAY_MS = 24 * 60 * 60 * 1000;

  static streakWeeks(dates: string[]): number {
    if (dates.length === 0) return 0;
    const weeks = new Set(dates.map(CoachService.weekOf));
    let cursor = Math.max(...weeks);
    let streak = 0;
    while (weeks.has(cursor)) {
      streak += 1;
      cursor -= 7 * CoachService.DAY_MS;
    }
    return streak;
  }

  static quarterSessions(dates: string[]): number {
    if (dates.length === 0) return 0;
    const days = dates.map((d) => {
      const [y, m, day] = d.split("-").map(Number);
      return Date.UTC(y, (m || 1) - 1, day || 1);
    });
    const cutoff = Math.max(...days) - 91 * CoachService.DAY_MS;
    return days.filter((t) => t >= cutoff).length;
  }

  /**
   * One session's full content by immutable OR legacy id, SCOPED to the coach
   * that owns it. Null when the id names nothing for that coach, so a leader
   * can never read another leader's report, and an unknown id reports
   * not-found rather than silently showing a different session.
   */
  async getReportDetail(
    coachId: string,
    reportId: string,
    audience: "leader" | "admin" = "leader",
  ): Promise<CoachReport | null> {
    const row = await this.reportsRepository.getDetail(coachId, reportId, {
      includeHeld: audience === "admin",
    });
    if (row) {
      const report = rowToReport({
        id: row.id,
        session_date: row.date,
        summary: row.summary,
        metrics: row.metrics,
        body: row.body,
      }) as unknown as CoachReport;
      const [overlaid] = await this.overlayReports(coachId, [report]);
      const resolved = overlaid ?? report;
      // Detail-only: WHETHER we hold a recording, never where. The address is
      // minted separately, one session at a time (task 4.5).
      const media = (await this.describeRetainedMedia(coachId, [row.id])).get(
        row.id,
      );
      return {
        ...resolved,
        hasRetainedRecording: media?.hasRetainedRecording ?? false,
      } as CoachReport;
    }
    return null;
  }

  async getReports(userId: string): Promise<CoachReport[] | null> {
    const record = await this.recordFor(userId);
    if (!record) return null;
    const stored = await this.coachRepository.getSettings(userId);
    const fallback = stored?.zoomLink ?? record.zoomLink ?? "";
    return this.overlayReports(
      record.id,
      await this.reportsFor(record, "leader"),
      fallback,
    );
  }

  async getTrends(userId: string): Promise<CoachTrends | null> {
    const record = await this.recordFor(userId);
    if (!record) return null;
    return CoachService.buildTrends(await this.reportsFor(record, "leader"));
  }

  // ─── Admin oversight (every leader) ──────────────────────────────────────

  /** Roster summary for the admin landing view. Includes admin-added leaders
   *  (0 sessions until the pipeline produces their first report). */
  async listCoaches(): Promise<CoachSummary[]> {
    const [records, changes] = await Promise.all([
      this.recordsWithStoreReports(),
      this.addressChanges(),
    ]);
    return records.map((c) => {
      // reports are stored newest-first.
      const latest = c.reports[0] ?? null;
      return {
        id: c.id,
        name: c.name,
        group: c.group,
        coachName: c.coachName,
        sessionCount: c.reports.length,
        addressChange: changes.get(c.id) ?? null,
        latest: latest
          ? {
              date: latest.date,
              dateLabel: latest.dateLabel,
              score: latest.score,
              status: latest.status,
              statusEmoji: latest.statusEmoji,
            }
          : null,
      };
    });
  }

  /** A specific coach's reports by id (admin drill-in), with recording + notes
   *  overlaid. null → unknown id. */
  async getReportsById(coachId: string): Promise<CoachReport[] | null> {
    const record = await this.resolveById(coachId);
    if (!record) return null;
    // Auto-attach the leader's saved meeting link (looked up by their account
    // email) so each session carries a recording link on the admin drill-in too.
    const fallback =
      (await this.coachRepository.getZoomLinkByEmail(record.email)) ||
      record.zoomLink ||
      "";
    const reports = await this.overlayReports(
      record.id,
      await this.reportsFor(record, "admin"),
      fallback,
    );
    const media = await this.describeRetainedMedia(
      record.id,
      reports.map((r) => r.id),
    );
    return reports.map((r) => ({
      ...r,
      hasRetainedRecording: media.get(r.id)?.hasRetainedRecording ?? false,
    }));
  }

  /** A specific coach's trends by id (admin drill-in). null → unknown id. */
  async getTrendsById(coachId: string): Promise<CoachTrends | null> {
    const record = await this.resolveById(coachId);
    return record
      ? CoachService.buildTrends(await this.reportsFor(record, "admin"))
      : null;
  }

  /** Profile header for an admin viewing a specific coach. */
  async getProfileById(coachId: string): Promise<{
    id: string;
    name: string;
    group: string;
    coachName: string;
  } | null> {
    const c = await this.resolveById(coachId);
    return c
      ? { id: c.id, name: c.name, group: c.group, coachName: c.coachName }
      : null;
  }

  // ─── Admin writes: add leader · recording link · notes ───────────────────

  async addLeader(
    adminUserId: string,
    input: { email: string; name?: string; group?: string; coachName?: string },
  ): Promise<
    | { ok: true; coach: CoachSummary }
    | { ok: false; reason: "duplicate" }
    | { ok: false; reason: "group-address" }
    | { ok: false; reason: "no-slug" }
    | { ok: false; reason: "slug-taken"; slug: string }
    | {
        ok: false;
        reason: "keyword-conflict";
        conflicts: Array<{ keyword: string; leader: string }>;
      }
  > {
    const email = input.email.trim().toLowerCase();
    if (await this.resolveByEmail(email))
      return { ok: false, reason: "duplicate" };
    if (await isGroupAddress(this.db, email))
      return { ok: false, reason: "group-address" };

    const name = input.name?.trim() || CoachService.nameFromEmail(email);
    const slug = leaderSlug(name);
    if (!slug) return { ok: false, reason: "no-slug" };
    if (await this.coachRepository.findLeaderBySlug(slug))
      return { ok: false, reason: "slug-taken", slug };
    let row: AddedLeaderRow;
    try {
      const added = await withLeaderKeywordLock(this.db, async (scoped) => {
        const conflicts = await keywordsInName(scoped, name);
        if (conflicts.length > 0) return conflicts;
        return new CoachRepository(scoped).addLeader({
          slug,
          email,
          name,
          group: input.group?.trim() ?? "",
          coachName: input.coachName?.trim() ?? "",
          invitedBy: adminUserId,
        });
      });
      if (Array.isArray(added))
        return { ok: false, reason: "keyword-conflict", conflicts: added };
      row = added;
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
      return (await this.coachRepository.findAddedLeaderByEmail(email))
        ? { ok: false, reason: "duplicate" }
        : { ok: false, reason: "slug-taken", slug };
    }
    await this.bindVerifiedAccount(slug, email);

    const mailer = isPlaceholderAddress(email) ? undefined : this.notification;
    try {
      const invitedBy = await this.displayNameFor(adminUserId);
      const portalUrl = `${process.env.APP_URL ?? ""}/coach`;
      await mailer?.sendEmail({
        to: { email, name },
        subject: "You've been added to VerseMate Coaching",
        text: `You've been added to the VerseMate coaching portal. Sign in at ${portalUrl} with this email to see your dashboard.`,
        html: render(CoachInvite({ name, invitedBy, portalUrl })),
      });
    } catch (err) {
      console.log("[CoachService] invite email failed:", err);
    }

    return {
      ok: true,
      coach: {
        id: slug,
        name,
        group: row.group_name,
        coachName: row.coach_name,
        sessionCount: 0,
        latest: null,
      },
    };
  }

  private canonicalReportId(
    coachId: string,
    reportId: string,
  ): Promise<string | null> {
    return this.reportsRepository.canonicalId(coachId, reportId);
  }

  /** Set (or clear) a session's recording URL. null → unknown coach/session. */
  async setRecordingLink(
    coachId: string,
    reportId: string,
    recordingUrl: string,
  ): Promise<string | null> {
    const record = await this.resolveById(coachId);
    if (!record) return null;
    // Canonicalise: an admin may act on a report addressed by a LEGACY id, and
    // the overlay row must store the report's current immutable id.
    const canonical = await this.canonicalReportId(coachId, reportId);
    if (!canonical) return null;
    return this.coachRepository.setRecordingLink(
      coachId,
      canonical,
      recordingUrl,
    );
  }

  /** Persist a coaching note on a session, email it to the leader, and return
   *  the saved note. null → unknown coach/session. */
  async addNote(
    coachId: string,
    reportId: string,
    authorUserId: string | null,
    body: string,
  ): Promise<CoachNoteView | "held" | null> {
    const record = await this.resolveById(coachId);
    if (!record) return null;
    const canonical = await this.canonicalReportId(coachId, reportId);
    if (!canonical) return null;
    const stored = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_reports")
      .select("held")
      .where("id", "=", canonical)
      .executeTakeFirst();
    if (stored?.held) return "held";
    const report = await this.getReportDetail(coachId, canonical, "admin");
    if (!report) return null;

    // Email the leader first; persist with the actual delivery outcome so the
    // note is never lost even if the mailer throws.
    let emailed = false;
    try {
      if (
        this.notification &&
        record.email &&
        !isPlaceholderAddress(record.email) &&
        !(await isGroupAddress(this.db, record.email))
      ) {
        const portalUrl = `${process.env.APP_URL ?? ""}/coach`;
        // Read the result. Mailgun failures are RETURNED, not thrown (that is
        // the whole point of SendResult), so the surrounding catch never fires
        // for a real send failure, and this recorded `emailed: true` for a 401
        // or a 500. The admin then saw the note marked as emailed and believed
        // the leader had been notified.
        const sent = (await this.notification.sendEmail({
          to: { email: record.email, name: record.name },
          subject: headerText(`Coaching note — ${report.session}`),
          text: body,
          html: render(
            CoachNote({
              name: record.name,
              sessionLabel: `${report.session} — ${report.dateLabel}`,
              body,
              portalUrl,
            }),
          ),
        })) as CoachSendResult | undefined;
        emailed = sent?.delivered === true;
      }
    } catch (err) {
      console.log("[CoachService] note email failed:", err);
    }

    const saved = await this.coachRepository.addNote({
      coachId,
      // persist the canonical id so the note attaches to the report's identity
      reportId: canonical,
      authorUserId,
      body,
      emailed,
    });
    return CoachService.toNoteView(saved);
  }

  /** Best-effort display name for a user id (for the invite email). */
  private async displayNameFor(userId: string): Promise<string | undefined> {
    const email = await this.emailFor(userId);
    if (!email) return undefined;
    const record = await this.resolveByEmail(email);
    return record?.name || CoachService.nameFromEmail(email);
  }

  // ─── Monthly cross-leader analysis ───────────────────────────────────────

  /** Program-wide + per-leader rollup for one YYYY-MM month, computed live
   *  from the dataset (current v3 weighted model). Mirrors the coaching
   *  pipeline's monthly summary. */
  async getMonthly(month: string): Promise<CoachMonthly> {
    const records = await this.recordsWithStoreReports();
    const prev = CoachService.prevMonth(month);

    // Canonical n→name map for the 12-dimension heatmap columns, plus the set
    // of months that actually have reports (for the picker).
    const dimNames = new Map<number, string>();
    const monthSet = new Set<string>();
    for (const c of records)
      for (const r of c.reports) {
        monthSet.add(r.date.slice(0, 7));
        for (const d of r.dimensions)
          if (!dimNames.has(d.n)) dimNames.set(d.n, d.name);
      }
    const dimList = [...dimNames.entries()].sort((a, b) => a[0] - b[0]);
    const availableMonths = [...monthSet].sort((a, b) => (a < b ? 1 : -1));

    const leaders: MonthlyLeader[] = [];
    let programSessions = 0;
    let programNewcomers = 0;
    const monthScores: number[] = [];
    const prevScores: number[] = [];
    const clusterSums = new Map<string, { sum: number; n: number }>();

    for (const c of records) {
      const inMonth = c.reports.filter((r) => r.date.startsWith(month));
      const inPrev = c.reports.filter((r) => r.date.startsWith(prev));
      if (inMonth.length === 0) continue;

      const avg = CoachService.mean(inMonth.map((r) => r.score));
      const prevAvg = inPrev.length
        ? CoachService.mean(inPrev.map((r) => r.score))
        : null;
      const band = CoachService.statusFor(avg);

      leaders.push({
        id: c.id,
        name: c.name,
        group: c.group,
        sessions: inMonth.length,
        avgScore: avg,
        status: band.label,
        statusEmoji: band.emoji,
        dimensions: dimList.map(([n, name]) => ({
          n,
          name,
          avg: CoachService.mean(
            inMonth
              .flatMap((r) => r.dimensions.filter((d) => d.n === n))
              .map((d) => d.score)
              .filter((s): s is number => s !== null),
          ),
        })),
        delta:
          avg !== null && prevAvg !== null
            ? Math.round((avg - prevAvg) * 10) / 10
            : null,
      });

      programSessions += inMonth.length;
      for (const r of inMonth) {
        programNewcomers += r.newcomers;
        monthScores.push(r.score);
        for (const cl of r.clusters) {
          if (cl.scorePct === null) continue;
          const acc = clusterSums.get(cl.name) ?? { sum: 0, n: 0 };
          acc.sum += cl.scorePct;
          acc.n += 1;
          clusterSums.set(cl.name, acc);
        }
      }
      for (const r of inPrev) prevScores.push(r.score);
    }

    leaders.sort((a, b) => (b.avgScore ?? -1) - (a.avgScore ?? -1));

    const programAvg = CoachService.mean(monthScores);
    const prevProgramAvg = prevScores.length
      ? CoachService.mean(prevScores)
      : null;

    return {
      month,
      monthLabel: CoachService.monthLabel(month),
      program: {
        sessions: programSessions,
        activeLeaders: leaders.length,
        newcomers: programNewcomers,
        avgScore: programAvg,
        clusters: CLUSTERS.map((cl) => {
          const acc = clusterSums.get(cl.name);
          return {
            name: cl.name,
            weight: cl.weight,
            avg: acc?.n ? Math.round((acc.sum / acc.n) * 10) / 10 : null,
          };
        }),
        delta:
          programAvg !== null && prevProgramAvg !== null
            ? Math.round((programAvg - prevProgramAvg) * 10) / 10
            : null,
      },
      leaders,
      availableMonths,
      ...(await this.programNarrative(month)),
    };
  }

  private async programNarrative(month: string): Promise<{
    narrative: CoachMonthlyNarrative | null;
    programReport?: ProgramReport;
  }> {
    const host = await this.narrativeFor(month);
    const produced = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_monthly_reports")
      .select("summary")
      .where("kind", "=", "program")
      .where("month", "=", month)
      .executeTakeFirst();
    if (!produced) return { narrative: host };
    const report = produced.summary as {
      executiveSummary?: string[];
      trends?: { text?: string[] };
    };
    return {
      narrative: host ?? {
        executiveSummary: report.executiveSummary ?? [],
        trends: report.trends?.text ?? [],
      },
      programReport: produced.summary as ProgramReport,
    };
  }

  // ─── Per-leader monthly summary ──────────────────────────────────────────

  private async narrativeFor(
    month: string,
  ): Promise<CoachMonthlyNarrative | null> {
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_monthly_narratives")
      .select(["executive_summary", "trends"])
      .where("month", "=", month)
      .executeTakeFirst();
    return row
      ? {
          executiveSummary: row.executive_summary as string[],
          trends: row.trends as string[],
        }
      : null;
  }

  private async importedSummaries(
    coachId: string,
  ): Promise<Record<string, LeaderMonthlySummary>> {
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_monthly_leader_summaries")
      .select(["month", "summary"])
      .where("coach_id", "=", coachId)
      .execute();
    return Object.fromEntries(
      rows.map((r) => [r.month, r.summary as unknown as LeaderMonthlySummary]),
    );
  }

  private async leaderMonthlyFor(
    record: CoachRecord,
    month: string,
    audience: "leader" | "admin",
  ): Promise<LeaderMonthlyResponse> {
    const byMonth = await this.importedSummaries(record.id);
    const reports = await this.reportsFor(record, audience);
    const months = new Set([
      ...Object.keys(byMonth),
      ...reports.map((r) => r.date.slice(0, 7)),
    ]);
    const derived = byMonth[month]
      ? null
      : CoachService.deriveMonthlySummary(record, month, reports);
    return {
      profile: { id: record.id, name: record.name, group: record.group },
      summary:
        byMonth[month] ??
        (derived && (await this.withMonthlyProse(derived, audience))),
      availableMonths: [...months].sort((a, b) => (a < b ? 1 : -1)),
    };
  }

  private async withMonthlyProse(
    derived: LeaderMonthlySummary,
    audience: "leader" | "admin",
  ): Promise<LeaderMonthlySummary> {
    const written = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_monthly_reports")
      .select("summary")
      .where("kind", "=", "leader")
      .where("coach_id", "=", derived.leaderId)
      .where("month", "=", derived.month)
      .$if(audience === "leader", (q) => q.where("state", "=", "sent"))
      .executeTakeFirst();
    if (!written) return derived;
    const prose = written.summary as LeaderMonthlySummary;
    return {
      ...derived,
      ...(prose.profile ? { profile: prose.profile } : {}),
      clusters: derived.clusters.map((c) => ({
        ...c,
        insight: prose.clusters?.find((p) => p.name === c.name)?.insight ?? "",
      })),
      strengths: prose.strengths ?? [],
      growth: prose.growth ?? [],
      trends: prose.trends ?? [],
      conversationGuide: prose.conversationGuide ?? [],
      focus: { ...derived.focus, goals: prose.focus?.goals ?? [] },
    };
  }

  private static readonly CLUSTER_KEYS: Record<
    string,
    keyof LeaderMonthlyClusterAvg
  > = {
    "Teaching Craft": "tc",
    "Building Ministry": "bm",
    "Engaging People": "ep",
    "Being Real": "br",
  };

  static deriveMonthlySummary(
    record: CoachRecord,
    month: string,
    reports: CoachReport[],
  ): LeaderMonthlySummary | null {
    const chrono = (m: string) =>
      reports
        .filter((r) => r.date.startsWith(m))
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const inMonth = chrono(month);
    if (inMonth.length === 0) return null;
    const prior = CoachService.prevMonth(month);
    const composite = CoachService.mean(inMonth.map((r) => r.score)) ?? 0;
    const priorComposite = CoachService.mean(chrono(prior).map((r) => r.score));
    const status = CoachService.statusFor(composite);
    const round1 = (n: number) => Math.round(n * 10) / 10;

    const clusterPct = (r: CoachReport, name: string) => {
      const pct = r.clusters.find((c) => c.name === name)?.scorePct;
      return pct === null || pct === undefined ? null : Math.round(pct);
    };
    const clusterMean = (name: string) => {
      const pcts = inMonth
        .map((r) => clusterPct(r, name))
        .filter((p): p is number => p !== null);
      return pcts.length ? Math.round(CoachService.mean(pcts) as number) : null;
    };
    const byKey = (pick: (name: string) => number | null) => {
      const out: LeaderMonthlyClusterAvg = {
        tc: null,
        bm: null,
        ep: null,
        br: null,
      };
      for (const c of CLUSTERS)
        out[CoachService.CLUSTER_KEYS[c.name]] = pick(c.name);
      return out;
    };
    const clusterAvg = byKey(clusterMean);

    const dimMeans = DIMENSIONS.map((d) => ({
      ...d,
      avg: CoachService.mean(
        inMonth
          .flatMap((r) => r.dimensions.filter((x) => x.n === d.n))
          .map((x) => x.score)
          .filter((x): x is number => x !== null),
      ),
    }));
    const clusters = CLUSTERS.map((c) => {
      const scored = dimMeans
        .filter((d) => d.cluster === c.name && d.avg !== null)
        .map((d) => ({ name: d.name, val: d.avg as number }));
      const avgPct = clusterMean(c.name);
      return {
        key: CoachService.CLUSTER_KEYS[c.name],
        name: c.name,
        weight: c.weight,
        avgPct,
        statusLabel: CoachService.statusFor(avgPct).label,
        strongestDim: scored.length
          ? scored.reduce((a, b) => (b.val > a.val ? b : a))
          : null,
        weakestDim: scored.length
          ? scored.reduce((a, b) => (b.val < a.val ? b : a))
          : null,
        insight: "",
      };
    });
    const focus = clusters
      .filter((c) => c.avgPct !== null)
      .reduce<(typeof clusters)[number] | null>(
        (a, b) =>
          a === null || (b.avgPct as number) < (a.avgPct as number) ? b : a,
        null,
      );
    const clusterOf = new Map(DIMENSIONS.map((d) => [d.n, d.cluster]));

    return {
      month,
      monthLabel: CoachService.monthLabel(month),
      priorMonthLabel: CoachService.monthLabel(prior),
      leaderId: record.id,
      leaderName: record.name,
      group: record.group,
      sessionsCount: inMonth.length,
      composite,
      status,
      priorComposite,
      delta:
        priorComposite === null ? null : round1(composite - priorComposite),
      clusterAvg,
      glance: {
        rows: inMonth.map((r) => ({
          date: r.date,
          session: r.session,
          ...byKey((name) => clusterPct(r, name)),
          composite: r.score,
          status: r.status,
        })),
        avg: { ...clusterAvg, composite, status: status.label },
      },
      trajectory: inMonth.map((r, i) => ({
        date: r.date,
        session: r.session,
        composite: r.score,
        status: r.status,
        delta: i === 0 ? null : round1(r.score - inMonth[i - 1].score),
      })),
      clusters,
      strengths: inMonth.flatMap((r) =>
        (r.feedback?.strengths ?? []).map((text) => ({
          text,
          session: r.date,
        })),
      ),
      growth: inMonth.flatMap((r) =>
        (r.feedback?.improvements ?? []).map((text) => ({
          text,
          session: r.date,
        })),
      ),
      trends: [],
      conversationGuide: [],
      focus: {
        clusterName: focus?.name ?? "",
        clusterPct: focus?.avgPct ?? null,
        goals: [],
      },
      sessions: inMonth.map((r) => ({
        date: r.date,
        session: r.session,
        composite: r.score,
        status: r.status,
        dimensions: r.dimensions.map((d) => ({
          n: d.n,
          name: d.name,
          cluster: clusterOf.get(d.n) ?? "",
          score: d.score,
          note: d.note ?? "",
        })),
      })),
    };
  }

  /** The signed-in leader's own monthly summary for a month. null → the
   *  account is not a coachee (403). */
  async getMyMonthlySummary(
    userId: string,
    month: string,
  ): Promise<LeaderMonthlyResponse | null> {
    const record = await this.recordFor(userId);
    if (!record) return null;
    return this.leaderMonthlyFor(record, month, "leader");
  }

  /** A specific leader's monthly summary (admin drill-in). null → unknown id. */
  async getMonthlySummaryById(
    coachId: string,
    month: string,
  ): Promise<LeaderMonthlyResponse | null> {
    const record = await this.resolveById(coachId);
    if (!record) return null;
    return this.leaderMonthlyFor(record, month, "admin");
  }

  private static mean(nums: number[]): number | null {
    if (nums.length === 0) return null;
    return (
      Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 10) / 10
    );
  }

  /** Highest status band whose min the score meets (bands are stored desc). */
  private static statusFor(score: number | null): {
    label: string;
    emoji: string;
  } {
    if (score === null) return { label: "", emoji: "" };
    const band = STATUS_BANDS.find((b) => score >= b.min);
    return band
      ? { label: band.label, emoji: band.emoji }
      : { label: "", emoji: "" };
  }

  /** "2026-07" → "2026-06". */
  private static prevMonth(month: string): string {
    const [y, m] = month.split("-").map(Number);
    if (!y || !m) return month;
    const d = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
    return `${d.y}-${String(d.m).padStart(2, "0")}`;
  }

  /** "2026-07" → "July 2026". */
  private static monthLabel(month: string): string {
    const names = [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ];
    const [y, m] = month.split("-").map(Number);
    if (!y || !m || m < 1 || m > 12) return month;
    return `${names[m - 1]} ${y}`;
  }

  async setZoomLink(userId: string, zoomLink: string): Promise<string | null> {
    const record = await this.recordFor(userId);
    if (!record) return null;
    return this.coachRepository.setZoomLink(userId, zoomLink);
  }

  /** True when the user belongs to the coach portal at all, a coachee OR a
   *  program admin. Church + Bible-coach settings are writable by both. */
  private async isPortalMember(userId: string): Promise<boolean> {
    if (await this.recordFor(userId)) return true;
    return this.isAdmin(userId);
  }

  async setAffiliatedChurch(
    userId: string,
    affiliatedChurch: string,
  ): Promise<string | null> {
    if (!(await this.isPortalMember(userId))) return null;
    return this.coachRepository.setAffiliatedChurch(userId, affiliatedChurch);
  }

  async setBibleCoach(
    userId: string,
    bibleCoach: string,
  ): Promise<string | null> {
    if (!(await this.isPortalMember(userId))) return null;
    return this.coachRepository.setBibleCoach(userId, bibleCoach);
  }

  // ─── Classes (many per leader) ────────────────────────────────────────────
  // Every class op is gated on the caller owning classes (classOwnerFor): a
  // coachee, or an admin who is not one, whose classes are their account's
  // alone. Admins also read and schedule the whole cohort's (listAllClasses,
  // adminAddClass...). Every change tells the notetaker, which records the
  // classes (coach-notetaker.ts).

  /** Tells the notetaker the classes changed; replaced in tests. */
  notifyNotetaker: () => Promise<void> = () => pingNotetaker();

  private classesChanged(): void {
    // Not awaited: the leader's save never waits on the notetaker.
    void this.notifyNotetaker();
  }

  private static ownerOf(userId: string, record: CoachRecord) {
    return { userId, coachId: record.id };
  }

  /** Whose classes the signed-in user manages, and the addresses their Zoom
   *  account may be connected on. A leader: their account and roster id, and
   *  both addresses. An admin who is not a leader: their account alone, so an
   *  admin can schedule, connect and record classes of their own. null →
   *  neither. */
  private async classOwnerFor(userId: string): Promise<{
    owner: CoachClassOwner;
    addresses: Set<string>;
    /** Whose Zoom connection a meeting change acts on (notetaker D32). */
    coach: { userId: string; emails: string[] };
    /** The connection is theirs: tied to this account from the portal, or
     *  on one of their addresses. */
    owns: (c: { email: string; vmUser?: string }) => boolean;
  } | null> {
    const record = await this.recordFor(userId);
    let owner: CoachClassOwner;
    let addresses: Set<string>;
    if (record) {
      owner = CoachService.ownerOf(userId, record);
      addresses = await this.coachAddresses(userId, record);
    } else {
      if (!(await this.isAdmin(userId))) return null;
      const email = await this.emailFor(userId);
      owner = { userId, coachId: null };
      addresses = new Set(email ? [email] : []);
    }
    return {
      owner,
      addresses,
      coach: { userId, emails: [...addresses] },
      owns: (c) =>
        (Boolean(c.vmUser) && c.vmUser === userId) || addresses.has(c.email),
    };
  }

  /** True when the user has classes of their own: a leader or an admin. */
  async ownsClasses(userId: string): Promise<boolean> {
    return (await this.classOwnerFor(userId)) !== null;
  }

  /** The meeting a class-meeting change produced, or the coach-facing reason
   *  it could not be made (notetaker D31): the class is then left as it was. */
  private static meetingOrRefuse(res: MeetingResult): NotetakerMeeting | null {
    if (res.ok) return res.meeting;
    const why: Record<typeof res.problem, string> = {
      not_connected:
        "Connect your Zoom account first: the meeting is made in your Zoom.",
      reconnect_required:
        "Reconnect your Zoom account to let VerseMate create and change its meetings.",
      not_their_meeting:
        "This class's meeting isn't in your connected Zoom account, so VerseMate can't change it.",
      invalid:
        "A Zoom meeting needs the class's first date, start time and time zone.",
      zoom_refused: `Zoom refused the change${res.detail ? `: ${res.detail}` : "."}`,
      unavailable:
        "The notetaker isn't reachable right now, so Zoom wasn't changed. Try again in a minute.",
    };
    if (res.problem === "invalid") throw new ValidationError(why.invalid);
    throw new ConflictError(why[res.problem], { code: res.problem });
  }

  private static classMeeting(input: CoachClassInput) {
    return {
      name: input.name,
      classDate: input.classDate,
      startTime: input.startTime,
      timeZone: input.timeZone,
      recurrence: input.recurrence,
    };
  }

  /** The Zoom meeting id of one of the caller's classes; refuses when the
   *  class has no Zoom link. null → no such class of theirs. */
  private async ownClassMeetingId(
    owner: CoachClassOwner,
    classId: string,
  ): Promise<string | null> {
    const cls = (await this.coachRepository.listClasses(owner)).find(
      (c) => c.id === classId,
    );
    if (!cls) return null;
    const meetingId = zoomMeetingId(cls.zoomLink);
    if (!meetingId)
      CoachService.meetingOrRefuse({
        ok: false,
        problem: "not_their_meeting",
        detail: "",
      });
    return meetingId;
  }

  /** A leader's (or admin's) classes, most-recently-updated first. null →
   *  neither a coach nor an admin. */
  async getClasses(userId: string): Promise<CoachClass[] | null> {
    const mine = await this.classOwnerFor(userId);
    if (!mine) return null;
    return this.coachRepository.listClasses(mine.owner);
  }

  /** Add a class. `createZoomMeeting`: the notetaker first creates its Zoom
   *  meeting in the caller's connected account and the class takes its link;
   *  when Zoom can't, nothing is saved (ConflictError / ValidationError). */
  async addClass(
    userId: string,
    input: CoachClassInput,
    opts: { createZoomMeeting?: boolean } = {},
  ): Promise<CoachClass | null> {
    const mine = await this.classOwnerFor(userId);
    if (!mine) return null;
    let toSave = input;
    if (opts.createZoomMeeting) {
      const meeting = CoachService.meetingOrRefuse(
        await notetakerCreateMeeting(
          mine.coach,
          CoachService.classMeeting(input),
        ),
      );
      if (!meeting?.joinUrl)
        CoachService.meetingOrRefuse({
          ok: false,
          problem: "unavailable",
          detail: "",
        });
      toSave = { ...input, zoomLink: meeting?.joinUrl ?? "" };
    }
    const created = await this.coachRepository.createClass(mine.owner, toSave);
    this.classesChanged();
    return created;
  }

  /** Update a class the caller owns. null → not a coach OR unknown class id
   *  (both surface to the caller the same way; the plugin maps to 403/404).
   *  `syncZoom`: its Zoom meeting (in the caller's connected account) is
   *  rescheduled first; when Zoom can't, the class is left as it was. */
  async updateClass(
    userId: string,
    classId: string,
    input: CoachClassInput,
    opts: { syncZoom?: boolean } = {},
  ): Promise<CoachClass | null> {
    const mine = await this.classOwnerFor(userId);
    if (!mine) return null;
    if (opts.syncZoom) {
      const meetingId = await this.ownClassMeetingId(mine.owner, classId);
      if (!meetingId) return null;
      CoachService.meetingOrRefuse(
        await notetakerUpdateMeeting(
          mine.coach,
          meetingId,
          CoachService.classMeeting(input),
        ),
      );
    }
    const updated = await this.coachRepository.updateClass(
      mine.owner,
      classId,
      input,
    );
    if (updated) this.classesChanged();
    return updated;
  }

  /** Delete a class the caller owns. Returns 'not_coach' | 'not_found' |
   *  'deleted' so the plugin can pick the right status. */
  async removeClass(
    userId: string,
    classId: string,
    opts: { deleteZoomMeeting?: boolean } = {},
  ): Promise<"not_coach" | "not_found" | "deleted"> {
    const mine = await this.classOwnerFor(userId);
    if (!mine) return "not_coach";
    if (opts.deleteZoomMeeting) {
      // Zoom first: when its meeting can't be deleted, the class stays.
      const meetingId = await this.ownClassMeetingId(mine.owner, classId);
      if (!meetingId) return "not_found";
      CoachService.meetingOrRefuse(
        await notetakerDeleteMeeting(mine.coach, meetingId),
      );
    }
    const theirs = (await this.coachRepository.listClasses(mine.owner)).some(
      (c) => c.id === classId,
    );
    if (!theirs) return "not_found";
    // Its recordings' files first: the rows go with the class.
    await this.classRecordings().removeAllFor(classId);
    const ok = await this.coachRepository.deleteClass(mine.owner, classId);
    if (ok) this.classesChanged();
    return ok ? "deleted" : "not_found";
  }

  /** A class's recordings page: a new link (the old one stops working) or
   *  off. The caller's own class; null → not a coach/admin or not theirs. */
  async setClassSharing(
    userId: string,
    classId: string,
    action: "new" | "off",
  ): Promise<CoachClass | null> {
    const mine = await this.classOwnerFor(userId);
    if (!mine) return null;
    return this.coachRepository.setShareToken(
      mine.owner,
      classId,
      action === "new" ? newShareToken() : null,
    );
  }

  /** The same for an admin, on any class. null → unknown class id. */
  async adminSetClassSharing(
    classId: string,
    action: "new" | "off",
  ): Promise<CoachClass | null> {
    return this.coachRepository.setShareToken(
      null,
      classId,
      action === "new" ? newShareToken() : null,
    );
  }

  /** An admin schedules a class for a roster leader, signed up or not. null →
   *  no such leader. */
  async adminAddClass(
    coachId: string,
    input: CoachClassInput,
  ): Promise<AdminCoachClass | null> {
    const record = await this.resolveById(coachId);
    if (!record) return null;
    const created = await this.coachRepository.createClass(
      {
        userId: await this.coachRepository.leaderUserId(record.id),
        coachId: record.id,
      },
      input,
    );
    this.classesChanged();
    return {
      ...created,
      leader: { id: record.id, name: record.name, email: record.email },
    };
  }

  /** An admin edits any class. null → unknown class id. */
  async adminUpdateClass(
    classId: string,
    input: CoachClassInput,
  ): Promise<CoachClass | null> {
    const updated = await this.coachRepository.updateClass(
      null,
      classId,
      input,
    );
    if (updated) this.classesChanged();
    return updated;
  }

  /** An admin deletes any class. false → unknown class id. */
  async adminRemoveClass(classId: string): Promise<boolean> {
    await this.classRecordings().removeAllFor(classId);
    const ok = await this.coachRepository.deleteClass(null, classId);
    if (ok) this.classesChanged();
    return ok;
  }

  /** Every leader's classes with owner identity resolved (admin export). The
   *  owner is the roster leader the class was scheduled for; a class made
   *  before classes carried that resolves through its account's current
   *  address, and an admin's own class (no roster leader) shows the admin's
   *  name and account address, which is where their Zoom is connected. */
  async listAllClasses(): Promise<AdminCoachClass[]> {
    const rows = await this.coachRepository.listAllClasses();
    // Resolve each distinct owner once.
    const byCoach = new Map<string, CoachRecord | null>();
    const byUser = new Map<
      string,
      { email: string | null; name: string | null; record: CoachRecord | null }
    >();
    const out: AdminCoachClass[] = [];
    for (const row of rows) {
      const { userId, coachId, ...cls } = row;
      let record: CoachRecord | null = null;
      let email: string | null = null;
      let ownName: string | null = null;
      if (coachId) {
        if (!byCoach.has(coachId))
          byCoach.set(coachId, await this.resolveById(coachId));
        record = byCoach.get(coachId) ?? null;
        email = record?.email ?? null;
      }
      if (!record && userId) {
        if (!byUser.has(userId)) {
          const address = await this.emailFor(userId);
          byUser.set(userId, {
            email: address,
            name: await this.accountNameFor(userId),
            record: address ? await this.resolveByEmail(address) : null,
          });
        }
        const found = byUser.get(userId);
        record = found?.record ?? null;
        email = found?.email ?? null;
        if (!record && !coachId) ownName = found?.name ?? null;
      }
      out.push({
        ...cls,
        leader: {
          id: record?.id ?? coachId ?? null,
          name: record?.name ?? ownName ?? email ?? "Unknown",
          email: email ?? "",
        },
      });
    }
    return out;
  }

  /** What the notetaker records: every class marked for it that has a
   *  meeting link. Whether it has enough of a schedule to join is the
   *  notetaker's call, so the admin screen and the notetaker agree. */
  async notetakerClasses(): Promise<AdminCoachClass[]> {
    return (await this.listAllClasses()).filter(
      (c) => c.notetaker && c.zoomLink !== "",
    );
  }

  /** Whether the signed-in leader's Zoom account is connected to the
   *  notetaker: matched on their account address or roster address. null →
   *  not a coach. `known` false when the notetaker did not answer. */
  async notetakerStatus(userId: string): Promise<{
    known: boolean;
    connected: boolean;
    zoomEmail: string | null;
    canManageMeetings: boolean;
    portalConnectUrl: string;
  } | null> {
    const mine = await this.classOwnerFor(userId);
    if (!mine) return null;
    // The portal's Connect link names this account, so whichever Zoom account
    // authorizes is tied to it (notetaker D32).
    const link = portalConnectUrl(userId, await this.emailFor(userId));
    const zoom = await notetakerZoom();
    if (!zoom)
      return {
        known: false,
        connected: false,
        zoomEmail: null,
        canManageMeetings: false,
        portalConnectUrl: link,
      };
    const hit =
      zoom.connections.find((c) => c.vmUser === userId) ??
      zoom.connections.find((c) => mine.owns(c));
    return {
      known: true,
      portalConnectUrl: link,
      connected: Boolean(hit),
      zoomEmail: hit?.email ?? null,
      // Class Setup may create, change and delete this account's meetings;
      // false while connected → the coach connects again (notetaker D31).
      canManageMeetings: hit?.canManage ?? false,
    };
  }

  /** The addresses a leader's Zoom account may be on: their account's and
   *  their roster address, lowercased. */
  private async coachAddresses(
    userId: string,
    record: CoachRecord,
  ): Promise<Set<string>> {
    return new Set(
      [await this.emailFor(userId), record.email]
        .filter((e): e is string => Boolean(e))
        .map((e) => e.trim().toLowerCase()),
    );
  }

  /** The signed-in leader's own scheduled Zoom meetings (their connected
   *  account), in Class Setup's terms, each marked with the class of theirs
   *  that already records it. null → not a coach; `available` false → the
   *  notetaker did not answer. */
  async notetakerMeetings(userId: string): Promise<{
    available: boolean;
    meetings: Array<NotetakerMeeting & { classId: string | null }>;
  } | null> {
    const mine = await this.classOwnerFor(userId);
    if (!mine) return null;
    const zoom = await notetakerZoom();
    if (!zoom) return { available: false, meetings: [] };
    const classes = await this.coachRepository.listClasses(mine.owner);
    const classFor = (meetingId: string) =>
      classes.find((c) => zoomMeetingId(c.zoomLink) === meetingId)?.id ?? null;
    return {
      available: true,
      meetings: zoom.meetings
        .filter((m) => mine.owns({ email: m.hostEmail, vmUser: m.hostVmUser }))
        .map(({ hostVmUser: _internal, ...m }) => ({
          ...m,
          classId: classFor(m.meetingId),
        })),
    };
  }

  /** What the bot did for the signed-in leader's classes: each class's next
   *  start and latest runs. null → not a coach; `available` false → the
   *  notetaker did not answer. */
  async notetakerActivityFor(userId: string): Promise<{
    available: boolean;
    classes: NotetakerActivity;
  } | null> {
    const mine = await this.classOwnerFor(userId);
    if (!mine) return null;
    const ids = new Set(
      (await this.coachRepository.listClasses(mine.owner)).map((c) => c.id),
    );
    const activity = await notetakerActivity();
    if (!activity) return { available: false, classes: {} };
    return {
      available: true,
      classes: Object.fromEntries(
        Object.entries(activity).filter(([id]) => ids.has(id)),
      ),
    };
  }

  /** The admin's view of what the bot did, for every class. */
  async notetakerActivityAll(): Promise<{
    available: boolean;
    classes: NotetakerActivity;
  }> {
    const activity = await notetakerActivity();
    return { available: activity !== null, classes: activity ?? {} };
  }

  /** The signed-in leader disconnects their Zoom account from the notetaker:
   *  only the accounts on their own addresses. null → not a coach;
   *  `disconnected` false → nothing was connected on those addresses;
   *  `available` false → the notetaker did not answer. */
  async notetakerDisconnectFor(userId: string): Promise<{
    available: boolean;
    disconnected: boolean;
  } | null> {
    const mine = await this.classOwnerFor(userId);
    if (!mine) return null;
    const gone = await notetakerDisconnect(
      mine.coach.emails,
      undefined,
      mine.coach.userId,
    );
    if (gone === null) return { available: false, disconnected: false };
    return { available: true, disconnected: gone.length > 0 };
  }

  /** The admin's view of the notetaker: who connected Zoom, each matched to a
   *  roster leader by address, and their scheduled meetings, each marked when
   *  a class already records it. null → the notetaker did not answer. */
  async notetakerZoomOverview(): Promise<{
    connections: Array<
      NotetakerConnection & { leader: { id: string; name: string } | null }
    >;
    meetings: Array<
      NotetakerMeeting & {
        leader: { id: string; name: string } | null;
        classId: string | null;
      }
    >;
  } | null> {
    const zoom = await notetakerZoom();
    if (!zoom) return null;
    const leaders = new Map<string, { id: string; name: string } | null>();
    const leaderFor = async (email: string) => {
      if (!leaders.has(email)) {
        const r = email ? await this.resolveByEmail(email) : null;
        leaders.set(email, r ? { id: r.id, name: r.name } : null);
      }
      return leaders.get(email) ?? null;
    };
    const classes = await this.coachRepository.listAllClasses();
    const classFor = (meetingId: string) =>
      classes.find((c) => zoomMeetingId(c.zoomLink) === meetingId)?.id ?? null;
    const connections = [];
    for (const c of zoom.connections)
      connections.push({ ...c, leader: await leaderFor(c.email) });
    const meetings = [];
    for (const m of zoom.meetings) {
      const { hostVmUser: _internal, ...meeting } = m;
      meetings.push({
        ...meeting,
        leader: await leaderFor(m.hostEmail),
        classId: classFor(m.meetingId),
      });
    }
    return { connections, meetings };
  }

  /** Derive the chart series from a coach's reports. Pure, exported shape
   *  matches the web client's CoachTrends. */
  static buildTrends(reports: CoachReport[]): CoachTrends {
    const chrono = [...reports].sort((a, b) => (a.date < b.date ? -1 : 1));

    const scoreSeries = chrono.map((r) => ({
      date: r.date,
      dateLabel: r.dateLabel,
      session: r.session,
      score: r.score,
      status: r.status,
      reportId: r.id,
    }));

    const clusterSeries: TrendRow[] = chrono.map((r) => {
      const row: TrendRow = { date: r.date, dateLabel: r.dateLabel };
      for (const c of r.clusters) row[c.name] = c.contribution;
      return row;
    });

    const dimensionSeries: TrendRow[] = chrono.map((r) => {
      const row: TrendRow = { date: r.date, dateLabel: r.dateLabel };
      for (const d of r.dimensions) row[d.name] = d.score;
      return row;
    });

    let delta: CoachTrends["delta"] = null;
    if (chrono.length >= 2) {
      const latest = chrono[chrono.length - 1];
      const prev = chrono[chrono.length - 2];
      delta = {
        score: Math.round((latest.score - prev.score) * 100) / 100,
        from: prev.score,
        to: latest.score,
        fromLabel: prev.dateLabel,
        toLabel: latest.dateLabel,
      };
    }

    return { scoreSeries, clusterSeries, dimensionSeries, delta };
  }
}
