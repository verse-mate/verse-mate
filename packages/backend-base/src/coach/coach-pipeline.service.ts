import { sql } from "kysely";

import type { db } from "../shared/shared.plugin";
import { ObjectStorageService } from "../shared/storage/storage.service";
import { CoachArchiveService } from "./coach-archive.service";
import { coachPipelineLive } from "./coach-cutover";
import {
  CoachDeliveryService,
  type DeliveryResult,
  releaseDeliveredVersions,
} from "./coach-delivery.service";
import { applyFirstLessonDetection } from "./coach-first-lesson";
import { CoachFrameService } from "./coach-frames.service";
import { storedEvidence } from "./coach-governance.service";
import { coachScoringBatch } from "./coach-models";
import {
  AttributionChangedError,
  CoachPublishService,
} from "./coach-publish.service";
import { REMINDER_TIME_ZONE } from "./coach-reminder.service";
import {
  CoachReportBodyService,
  HISTORY_SESSIONS,
} from "./coach-report-body.service";
import { rescoreReport } from "./coach-review.service";
import {
  AUTHENTICITY_DIMENSION,
  CoachScoringService,
  type ScoringResult,
  type ScoringVersion,
  authenticityBaseline,
} from "./coach-scoring.service";
import {
  CLASS_RECORDED,
  NO_TRANSCRIPT,
  noSpeech,
  notShadow,
  redeliverable,
  scorable,
  scoringVersionLiteral,
  unsentAfterPublish,
  versionDeliveredToLeader,
  waitingOnAPersonLast,
} from "./coach-session-state";
import { timedLinesFrom } from "./coach-transcript";
import type { CoachMailer } from "./coach.service";
import type {
  FirefliesDetailClient,
  FirefliesTranscriptDetail,
} from "./fireflies.client";
import type { CoachReportsWriter } from "./repository/coach-reports.repository";

/**
 * The pipeline, connected (change: port-coach-pipeline).
 *
 * Each stage was built and tested on its own and then never joined up: the
 * worker ran intake and retrieval and stopped, so scoring, publishing,
 * delivery, frame extraction, coverage and retention
 * were all unreachable code. Recordings were retrieved, stored and paid for,
 * and no report was ever produced from them.
 *
 * The join was not a missing call. `coach_report_dimension_scores.report_id` is
 * a NOT NULL foreign key to `coach_reports.id`, so scoring could not persist
 * before a report row existed, and publishing needs the composite that scoring
 * produces. Scoring now computes without writing, publishing creates the row,
 * and the dimensions are persisted into it. That order is the whole reason this
 * class exists.
 */

/** Stages a session passes through, in order. */
export type PipelineOutcome =
  | "scored-and-delivered"
  | "scored-awaiting-review"
  | "scoring-in-batch"
  | "scoring-failed"
  | "delivery-blocked"
  | "delivery-failed"
  | "attribution-changed"
  | "attribution-unresolved"
  | "no-transcript";

export interface PipelineResult {
  sourceSessionId: string;
  outcome: PipelineOutcome;
  reportId?: string;
  detail?: string;
}

/** How many retained sessions one tick carries through to a report. */
export const PIPELINE_BATCH_LIMIT = 5;

export const PIPELINE_ATTEMPT_LIMIT = 5;

const BATCH_UNREADABLE_LIMIT_MS = 2 * 24 * 3600_000;

export function monthEnding(sessionDate: string, now: Date): boolean {
  const today = now.toLocaleDateString("en-CA", {
    timeZone: REMINDER_TIME_ZONE,
  });
  const [year, month] = sessionDate.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return today >= lastDay;
}

const PARALLEL_RUN_HOLD =
  "parallel run: kept for admin comparison, nothing is sent until cutover";

const NOTETAKER_SHADOW_HOLD =
  "notetaker shadow: kept to compare with the Fireflies recording, never sent";

const DISPLACED_HOLD =
  "another copy of this class meeting is the report: this one is kept for admins and never sent";

const NO_MAILER_HOLD = "held until delivered: no mailer is configured";

/** Why a session ends in `no_transcript` (see coach-session-state). */
export const NO_TRANSCRIPT_REASON =
  "no class recorded: nobody spoke in the recording, so there is nothing to coach";

/**
 * How many sessions reported on before the empty-transcript check one run
 * reads the transcript of (see settleEarlierEmptyRecordings).
 */
export const EARLIER_RECORDINGS_PER_RUN = 20;

/** nameLeader's answer for a rotating class's recording nobody spoke in. */
const NOBODY_SPOKE = Symbol("nobody spoke");

const NOT_A_PARALLEL_RUN_COPY = sql<boolean>`NOT EXISTS (
  SELECT 1 FROM coach_intake_sessions s
  WHERE s.report_id = coach_reports.id
    AND (s.parallel_run OR s.shadow OR s.fallback_of IS NOT NULL)
)`;

function newVersionHold(version: ScoringVersion | undefined): string {
  return `held for review: the first report to this leader under scoring version ${version?.languageModel ?? "unknown"} / prompt ${version?.promptVersion ?? "unknown"} / settings ${JSON.stringify(version?.settings ?? null)}`;
}

export class CoachPipelineService {
  private readonly scoring: CoachScoringService;
  private readonly frames: CoachFrameService;
  private readonly publish: CoachPublishService;
  private readonly delivery: CoachDeliveryService | null;
  private readonly body: CoachReportBodyService;
  private readonly storage: Pick<ObjectStorageService, "getGlobalObjectText">;
  private readonly now: () => Date;
  private readonly notetaker: FirefliesDetailClient | null;

  constructor(
    private readonly db: db,
    private readonly fireflies: FirefliesDetailClient,
    mailer: CoachMailer | null,
    deps: {
      scoring?: CoachScoringService;
      frames?: CoachFrameService;
      publish?: CoachPublishService;
      delivery?: CoachDeliveryService;
      body?: CoachReportBodyService;
      storage?: Pick<ObjectStorageService, "getGlobalObjectText">;
      now?: () => Date;
      notetaker?: FirefliesDetailClient;
    } = {},
  ) {
    this.notetaker = deps.notetaker ?? null;
    this.now = deps.now ?? (() => new Date());
    this.storage = deps.storage ?? new ObjectStorageService();
    this.scoring = deps.scoring ?? new CoachScoringService(db);
    this.body = deps.body ?? new CoachReportBodyService(this.scoring.ai);
    this.frames = deps.frames ?? new CoachFrameService();
    this.publish = deps.publish ?? new CoachPublishService(db);
    this.delivery =
      deps.delivery ?? (mailer ? new CoachDeliveryService(db, mailer) : null);
  }

  /**
   * Carry every session whose material is retained through to a report.
   *
   * The notetaker shadow's sessions are never in the leaders' run: they have
   * their own (`shadow: "only"`), which the worker makes after the leaders'
   * run has scored and delivered, so the shadow can neither take a leader's
   * place in the batch nor hold their reports up. That run redelivers nothing.
   * With the shadow off nobody asks for it, and its retained sessions wait:
   * turning the shadow off stops its scoring spend at once. A live notetaker
   * session is not a shadow: it is in the leaders' run like a bot session.
   */
  async run(
    opts: {
      uploadsOnly?: boolean;
      includeNotetaker?: boolean;
      shadow?: "exclude" | "only";
    } = {},
  ): Promise<PipelineResult[]> {
    const shadowOnly = opts.shadow === "only";
    const sessions = this.db
      .getOrCreateConnection()
      .selectFrom("coach_intake_sessions")
      .select([
        "source_session_id",
        "coach_id",
        "title",
        "retry_count",
        "parallel_run",
        "rotating_class_id",
        "source",
        "shadow",
        "scoring_batch_id",
        "scoring_batch_sent_at",
      ])
      .select(sql<string>`to_char(session_date, 'YYYY-MM-DD')`.as("date"))
      .where(scorable)
      .$if(shadowOnly, (q) => q.where("shadow", "=", true))
      .$if(!shadowOnly, (q) => q.where(notShadow))
      .$if(!shadowOnly && opts.uploadsOnly === true, (q) =>
        q.where("source", "in", [
          "upload",
          ...(opts.includeNotetaker ? ["notetaker"] : []),
        ]),
      )
      .orderBy("retry_count")
      .orderBy("observed_at");
    const due = [
      ...(await sessions.where("scoring_batch_id", "is not", null).execute()),
      ...(await sessions
        .where("scoring_batch_id", "is", null)
        .limit(PIPELINE_BATCH_LIMIT)
        .execute()),
    ];

    const out: PipelineResult[] = shadowOnly ? [] : await this.redeliver();
    let published = 0;
    const mayPublishBatch = () => published++ < PIPELINE_BATCH_LIMIT;
    for (const session of due) {
      let result: PipelineResult;
      try {
        result = await this.runOne(session, mayPublishBatch);
      } catch (error) {
        console.error(
          `[COACH-PIPELINE] ${session.source_session_id} threw:`,
          error,
        );
        result = {
          sourceSessionId: session.source_session_id,
          outcome: "scoring-failed",
          detail: error instanceof Error ? error.message : String(error),
        };
      }
      if (result.outcome === "scoring-failed") {
        await this.countScoringFailure(
          session.source_session_id,
          session.retry_count,
        );
        await this.queueForRedelivery(session.source_session_id);
      }
      out.push(result);
    }
    if (!shadowOnly) out.push(...(await this.settleEarlierEmptyRecordings()));
    return out;
  }

  /**
   * Sessions reported on before the pipeline checked for an empty transcript:
   * read each one's stored transcript once, and settle the ones nobody spoke
   * in like a session found so today. Their reports are kept, out of every list
   * and count (CLASS_RECORDED). A few per run, newest first; a transcript that
   * is gone or unreadable leaves its session as it is.
   */
  private async settleEarlierEmptyRecordings(): Promise<PipelineResult[]> {
    const conn = this.db.getOrCreateConnection();
    const due = await conn
      .selectFrom("coach_intake_sessions")
      .select("source_session_id")
      .where("report_id", "is not", null)
      .where("transcript_checked_at", "is", null)
      .where("state", "!=", NO_TRANSCRIPT)
      .orderBy("session_date", "desc")
      .orderBy("source_session_id")
      .limit(EARLIER_RECORDINGS_PER_RUN)
      .execute();
    const out: PipelineResult[] = [];
    for (const { source_session_id: id } of due) {
      let stored: string | null;
      try {
        stored = await this.storage.getGlobalObjectText(
          CoachArchiveService.transcriptKey(id),
        );
      } catch (error) {
        console.error(
          `[COACH-PIPELINE] ${id}: the stored transcript could not be read:`,
          error,
        );
        continue;
      }
      let sentences: Array<{ text?: unknown }> | null = null;
      try {
        const parsed = stored
          ? (JSON.parse(stored) as { sentences?: unknown })
          : null;
        sentences = Array.isArray(parsed?.sentences) ? parsed.sentences : null;
      } catch {
        sentences = null;
      }
      const nobodySpoke =
        sentences !== null &&
        noSpeech(sentences.map((s) => ({ text: String(s?.text ?? "") })));
      const updated = await conn
        .updateTable("coach_intake_sessions")
        .set(
          nobodySpoke
            ? {
                state: NO_TRANSCRIPT,
                no_transcript_from: sql<string>`state`,
                transcript_checked_at: sql`NOW()`,
                updated_at: sql`NOW()`,
              }
            : { transcript_checked_at: sql`NOW()` },
        )
        .where("source_session_id", "=", id)
        .where("transcript_checked_at", "is", null)
        // A send in flight finishes first; the next run reads it again
        .$if(nobodySpoke, (q) => q.where("state", "!=", "delivering"))
        .executeTakeFirst();
      if (nobodySpoke && Number(updated.numUpdatedRows ?? 0) > 0) {
        console.log(`[COACH-PIPELINE] ${id}: ${NO_TRANSCRIPT_REASON}`);
        out.push({
          sourceSessionId: id,
          outcome: "no-transcript",
          detail: NO_TRANSCRIPT_REASON,
        });
      }
    }
    return out;
  }

  private async redeliver(): Promise<PipelineResult[]> {
    const delivery = this.delivery;
    if (!delivery) return [];
    await releaseDeliveredVersions(this.db);
    const conn = this.db.getOrCreateConnection();
    const pending = await conn
      .selectFrom("coach_intake_sessions")
      .select(["source_session_id", "report_id"])
      .where(redeliverable)
      .orderBy(waitingOnAPersonLast)
      .orderBy("retry_count")
      .orderBy("updated_at")
      .limit(PIPELINE_BATCH_LIMIT)
      .execute();

    const out: PipelineResult[] = [];
    for (const session of pending) {
      const reportId = session.report_id as string;
      try {
        const result = await delivery.deliver({
          reportId,
          evidence: await storedEvidence(this.db, reportId),
        });
        out.push(deliveryOutcome(session.source_session_id, reportId, result));
      } catch (error) {
        console.error(
          `[COACH-PIPELINE] redelivery of ${session.source_session_id} threw:`,
          error,
        );
        out.push({
          sourceSessionId: session.source_session_id,
          outcome: "delivery-failed",
          reportId,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return out;
  }

  private async authenticityBaselineFor(
    coachId: string,
    sessionDate: string,
    sourceSessionId: string,
  ): Promise<number | null> {
    const prior = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_reports")
      .leftJoin("coach_report_dimension_scores as corrected", (join) =>
        join
          .onRef("corrected.report_id", "=", "coach_reports.id")
          .on("corrected.dimension_n", "=", AUTHENTICITY_DIMENSION),
      )
      .select([
        "corrected.report_id as correctedReport",
        "corrected.score as correctedScore",
        sql<string | null>`(
          SELECT d->>'score' FROM jsonb_array_elements(coach_reports.metrics->'dimensions') d
          WHERE (d->>'n')::int = ${AUTHENTICITY_DIMENSION}
          LIMIT 1
        )`.as("storedScore"),
      ])
      .where("coach_reports.coach_id", "=", coachId)
      .where("coach_reports.session_date", "<", sql<Date>`${sessionDate}::date`)
      .where("coach_reports.source_session_id", "!=", sourceSessionId)
      .where("coach_reports.held", "=", false)
      .where(NOT_A_PARALLEL_RUN_COPY)
      .where(CLASS_RECORDED)
      .orderBy("coach_reports.session_date", "desc")
      .orderBy("coach_reports.updated_at", "desc")
      .execute();
    return authenticityBaseline(
      prior.map((p) => {
        const value = p.correctedReport ? p.correctedScore : p.storedScore;
        const n =
          value === null || value === undefined ? Number.NaN : Number(value);
        return Number.isFinite(n) ? n : null;
      }),
    );
  }

  private async firstLessonFor(
    sourceSessionId: string,
    detected: string | null,
  ): Promise<boolean> {
    const stored = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_reports")
      .select(["first_lesson", "first_lesson_source"])
      .where("source_session_id", "=", sourceSessionId)
      .executeTakeFirst();
    return stored?.first_lesson_source === "admin"
      ? stored.first_lesson
      : detected !== null;
  }

  private async benchmarkHistory(
    coachId: string,
    sessionDate: string,
    sourceSessionId: string,
  ) {
    const conn = this.db.getOrCreateConnection();
    const leader = await conn
      .selectFrom("coach_leaders")
      .select("is_benchmark")
      .where("slug", "=", coachId)
      .executeTakeFirst();
    if (!leader?.is_benchmark) return null;
    const prior = await conn
      .selectFrom("coach_reports")
      .select(["metrics"])
      .select(sql<string>`to_char(session_date, 'YYYY-MM-DD')`.as("date"))
      .where("coach_id", "=", coachId)
      .where("session_date", "<", sql<Date>`${sessionDate}::date`)
      .where("source_session_id", "!=", sourceSessionId)
      .where("held", "=", false)
      .where(NOT_A_PARALLEL_RUN_COPY)
      .where(CLASS_RECORDED)
      .orderBy("session_date", "desc")
      .orderBy("updated_at", "desc")
      .limit(HISTORY_SESSIONS)
      .execute();
    return prior.map((p) => ({
      date: p.date,
      dimensions: (
        ((p.metrics ?? {}) as { dimensions?: Array<Record<string, unknown>> })
          .dimensions ?? []
      ).map((d) => ({
        n: Number(d.n),
        score: typeof d.score === "number" ? d.score : null,
      })),
    }));
  }

  private async deliveredUnder(
    coachId: string,
    version: ScoringVersion | undefined,
  ): Promise<boolean> {
    if (!version) return false;
    const { rows } = await sql<{
      delivered: boolean;
    }>`SELECT ${versionDeliveredToLeader(
      sql.val(coachId),
      scoringVersionLiteral(version),
    )} AS delivered`.execute(this.db.getOrCreateConnection());
    return rows[0]?.delivered === true;
  }

  /**
   * Settle a session whose recording nobody spoke in: `no_transcript`, the state
   * it had kept beside it, any scoring batch it was in let go. Only from
   * `retained`, the one state the run picks sessions in.
   */
  private async settleNoTranscript(
    sourceSessionId: string,
  ): Promise<PipelineResult> {
    await this.db
      .getOrCreateConnection()
      .updateTable("coach_intake_sessions")
      .set({
        state: NO_TRANSCRIPT,
        no_transcript_from: sql<string>`state`,
        transcript_checked_at: sql`NOW()`,
        scoring_batch_id: null,
        scoring_batch_sent_at: null,
        updated_at: sql`NOW()`,
      })
      .where("source_session_id", "=", sourceSessionId)
      .where("state", "=", "retained")
      .execute();
    console.log(`[COACH-PIPELINE] ${sourceSessionId}: ${NO_TRANSCRIPT_REASON}`);
    return {
      sourceSessionId,
      outcome: "no-transcript",
      detail: NO_TRANSCRIPT_REASON,
    };
  }

  private async queueForRedelivery(sourceSessionId: string): Promise<void> {
    await this.db
      .getOrCreateConnection()
      .updateTable("coach_intake_sessions")
      .set({ state: "delivery_pending", updated_at: sql`NOW()` })
      .where("source_session_id", "=", sourceSessionId)
      .where(unsentAfterPublish)
      .execute();
  }

  private async setScoringBatch(
    sourceSessionId: string,
    batchId: string | null,
  ): Promise<void> {
    await this.db
      .getOrCreateConnection()
      .updateTable("coach_intake_sessions")
      .set({
        scoring_batch_id: batchId,
        scoring_batch_sent_at: batchId ? this.now() : null,
        updated_at: sql`NOW()`,
      })
      .where("source_session_id", "=", sourceSessionId)
      .execute();
  }

  private async countScoringFailure(
    sourceSessionId: string,
    retryCount: number,
  ): Promise<void> {
    const attempts = retryCount + 1;
    await this.db
      .getOrCreateConnection()
      .updateTable("coach_intake_sessions")
      .set({
        retry_count: attempts,
        state:
          attempts >= PIPELINE_ATTEMPT_LIMIT ? "scoring_failed" : "retained",
        updated_at: sql`NOW()`,
      })
      .where("source_session_id", "=", sourceSessionId)
      .where("state", "=", "retained")
      .execute();
  }

  private async detailFor(
    session: {
      source_session_id: string;
      source: string;
      rotating_class_id?: number | null;
    },
    leaderName: string | null,
  ): Promise<{
    sentences: FirefliesTranscriptDetail["sentences"];
    duration: number | null;
  } | null> {
    // Only the Fireflies bot's sessions are read from the provider. An upload's
    // transcript and a notetaker session's are read from what the archive
    // stored (pseudonymised either way); a notetaker id sent to Fireflies
    // would only come back unknown.
    if (session.source === "bot")
      return this.fireflies.getTranscript(
        session.source_session_id,
        leaderName,
      );
    if (session.source === "notetaker" && leaderName && this.notetaker) {
      const read = await this.notetaker.getTranscript(
        session.source_session_id,
        leaderName,
      );
      if (read) return { sentences: read.sentences, duration: read.duration };
    }
    const stored = await this.storage.getGlobalObjectText(
      CoachArchiveService.transcriptKey(session.source_session_id),
    );
    if (!stored) return null;
    const parsed = JSON.parse(stored) as {
      sentences?: FirefliesTranscriptDetail["sentences"];
      duration?: number | null;
    };
    return {
      sentences: parsed.sentences ?? [],
      duration: parsed.duration ?? null,
    };
  }

  private async nameLeader(session: {
    source_session_id: string;
    source: string;
    rotating_class_id: number | null;
  }): Promise<string | typeof NOBODY_SPOKE | null> {
    const conn = this.db.getOrCreateConnection();
    const leaders = await conn
      .selectFrom("coach_rotating_class_leaders")
      .innerJoin(
        "coach_leaders",
        "coach_leaders.slug",
        "coach_rotating_class_leaders.leader_slug",
      )
      .select(["coach_leaders.slug as slug", "coach_leaders.name as name"])
      .where("class_id", "=", session.rotating_class_id as number)
      .orderBy("coach_leaders.slug")
      .execute();
    const detail = await this.detailFor(session, null);
    if (!detail) throw new Error("the transcript could not be read");
    const transcript = timedLinesFrom(detail.sentences);
    // Nobody to name in a room nobody spoke in
    if (noSpeech(transcript)) return NOBODY_SPOKE;
    const named = await this.scoring.nameRotatingLeader({
      transcript,
      leaders: leaders.map((l) => ({
        slug: l.slug as string,
        name: l.name,
      })),
    });
    const updated = await conn
      .updateTable("coach_intake_sessions")
      .set(
        named
          ? {
              coach_id: named.slug,
              leader_cue: named.cue,
              leader_cue_line: named.line,
              updated_at: sql`NOW()`,
            }
          : { leader_cue: "none", updated_at: sql`NOW()` },
      )
      .where("source_session_id", "=", session.source_session_id)
      .where("coach_id", "is", null)
      .executeTakeFirst();
    if (Number(updated.numUpdatedRows ?? 0) === 0) {
      const now = await conn
        .selectFrom("coach_intake_sessions")
        .select("coach_id")
        .where("source_session_id", "=", session.source_session_id)
        .executeTakeFirst();
      return now?.coach_id ?? null;
    }
    if (named)
      await conn
        .updateTable("coach_session_assets")
        .set({ coach_id: named.slug })
        .where("source_session_id", "=", session.source_session_id)
        .execute();
    return named?.slug ?? null;
  }

  private async uploadedByAnother(
    session: { source_session_id: string; source: string },
    coachId: string,
  ): Promise<string | null> {
    if (session.source !== "upload") return null;
    const upload = await this.db
      .getOrCreateConnection()
      .selectFrom("coach_uploads")
      .select("coach_id")
      .where("source_session_id", "=", session.source_session_id)
      .executeTakeFirst();
    return upload && upload.coach_id !== coachId
      ? "held for review: uploaded for another leader of the class than the one the transcript names"
      : null;
  }

  private async runOne(
    session: {
      source_session_id: string;
      retry_count: number;
      coach_id: string | null;
      title: string;
      date: string;
      parallel_run: boolean;
      source: string;
      shadow: boolean;
      rotating_class_id: number | null;
      scoring_batch_id: string | null;
      scoring_batch_sent_at: Date | null;
    },
    mayPublishBatch: () => boolean,
  ): Promise<PipelineResult> {
    const conn = this.db.getOrCreateConnection();
    const named = session.coach_id ?? (await this.nameLeader(session));
    if (named === NOBODY_SPOKE)
      return this.settleNoTranscript(session.source_session_id);
    const coachId = named;
    if (!coachId)
      return {
        sourceSessionId: session.source_session_id,
        outcome: "attribution-unresolved",
        detail:
          "the transcript did not name which of the rotating class's leaders led",
      };

    const batchId = session.scoring_batch_id;
    const batch = batchId
      ? await this.scoring.batchScoring(
          batchId,
          session.source_session_id,
          coachId,
        )
      : null;
    const waiting = (detail: string): PipelineResult => ({
      sourceSessionId: session.source_session_id,
      outcome: "scoring-in-batch",
      detail,
    });
    const closing = monthEnding(session.date, this.now());
    const unfinished =
      batch?.state === "pending" || batch?.state === "unreadable";
    if (closing && unfinished) {
      await this.scoring.cancelBatch(batchId as string);
    } else if (batch?.state === "pending") {
      return waiting(`waiting on scoring batch ${batchId}`);
    } else if (batch?.state === "unreadable") {
      const sent = session.scoring_batch_sent_at?.getTime() ?? 0;
      if (this.now().getTime() - sent < BATCH_UNREADABLE_LIMIT_MS)
        return waiting(`${batch.detail}; trying again next tick`);
      await this.scoring.cancelBatch(batchId as string);
    }
    if (batch?.state === "done" && !closing && !mayPublishBatch())
      return waiting(`scoring batch ${batchId} finished; published next tick`);
    if (batch && batch.state !== "done")
      await this.setScoringBatch(session.source_session_id, null);
    if (
      !(closing && unfinished) &&
      (batch?.state === "failed" || batch?.state === "unreadable")
    )
      return {
        sourceSessionId: session.source_session_id,
        outcome: "scoring-failed",
        detail: batch.detail,
      };

    const leader = await conn
      .selectFrom("coach_leaders")
      .select("name")
      .where("slug", "=", coachId)
      .executeTakeFirst();

    const detail = await this.detailFor(session, leader?.name ?? null);
    if (!detail) {
      return {
        sourceSessionId: session.source_session_id,
        outcome: "scoring-failed",
        detail: "the provider no longer returns this session",
      };
    }

    const transcript = timedLinesFrom(detail.sentences);
    // The empty Zoom room of a class that did not meet: no class, so no
    // report. Before scoring, so nothing is spent on it either.
    if (noSpeech(transcript))
      return this.settleNoTranscript(session.source_session_id);

    const lastAttempt = session.retry_count + 1 >= PIPELINE_ATTEMPT_LIMIT;
    const authenticity = await this.authenticityBaselineFor(
      coachId,
      session.date,
      session.source_session_id,
    );
    let framesFailed: string | null = null;
    let scored: ScoringResult;
    if (batch?.state === "done") {
      scored = await batch.score({
        transcript,
        sessionTitle: session.title,
        authenticityBaseline: authenticity,
      });
    } else {
      const recordingKey = CoachArchiveService.recordingKey(
        session.source_session_id,
      );
      const frames = await this.frames
        .extract(recordingKey, detail.duration)
        .then((f) => f.map((x) => x.data))
        .catch((error: unknown) => {
          framesFailed = `frames could not be taken from the recording: ${error instanceof Error ? error.message : String(error)}`;
          return [] as Uint8Array[];
        });
      if (framesFailed && !lastAttempt)
        return {
          sourceSessionId: session.source_session_id,
          outcome: "scoring-failed",
          detail: `${framesFailed}; retrying`,
        };
      const input = {
        transcript,
        sessionTitle: session.title,
        frames,
        authenticityBaseline: authenticity,
      };
      const sentId =
        coachScoringBatch() && !closing
          ? await this.scoring.submitBatch(
              input,
              session.source_session_id,
              coachId,
            )
          : null;
      if (sentId) {
        console.log(
          `[COACH-PIPELINE] ${session.source_session_id} sent in scoring batch ${sentId}`,
        );
        await this.setScoringBatch(session.source_session_id, sentId);
        return waiting(`sent in scoring batch ${sentId}`);
      }
      scored = await this.scoring.scoreSession(input);
    }
    const unobserved = framesFailed ?? scored.visualsUnobserved;
    if (
      batch?.state === "done" &&
      (!scored.ok || !scored.dimensions || (unobserved && !lastAttempt))
    )
      await this.setScoringBatch(session.source_session_id, null);
    if (!scored.ok || !scored.dimensions) {
      return {
        sourceSessionId: session.source_session_id,
        outcome: "scoring-failed",
        detail: `${scored.failure}: ${scored.detail ?? ""}`.trim(),
      };
    }

    if (unobserved && !lastAttempt)
      return {
        sourceSessionId: session.source_session_id,
        outcome: "scoring-failed",
        detail: `Visual Aids not observed, ${unobserved}; retrying`,
      };

    const dimensions = scored.dimensions;
    const duration = `${Math.round(detail.duration ?? 0)} min`;
    const generated = await this.body.generate({
      sessionTitle: session.title,
      sessionDate: session.date,
      duration,
      attendees: scored.attendees ?? null,
      newcomers: scored.newcomers ?? 0,
      transcript,
      dimensions,
      firstLesson: await this.firstLessonFor(
        session.source_session_id,
        scored.firstLessonLine ?? null,
      ),
      history: await this.benchmarkHistory(
        coachId,
        session.date,
        session.source_session_id,
      ),
    });
    const shadow = session.shadow;
    const delivering = !session.parallel_run && !shadow && coachPipelineLive();
    const holdReason =
      [
        scored.reviewReason,
        unobserved
          ? `held for review: Visual Aids not observed, ${unobserved}`
          : null,
        await this.uploadedByAnother(session, coachId),
        generated.issues.length > 0
          ? `held for review: report body: ${generated.issues.join("; ")}`
          : null,
      ]
        .filter(Boolean)
        .join("; ") || null;
    const versionHold =
      delivering && !(await this.deliveredUnder(coachId, scored.producedBy))
        ? newVersionHold(scored.producedBy)
        : null;
    const published = await this.db
      .getOrCreateConnection()
      .transaction()
      .execute(async (trx) => {
        const report = await this.publish.publish(
          {
            sourceSessionId: session.source_session_id,
            coachId,
            sessionDate: session.date,
            sessionTitle: session.title,
            base: scored.base ?? 0,
            clusters: scored.clusters ?? [],
            dimensions,
            bigIdeas: generated.body.bigIdeas,
            feedback: generated.body.feedback,
            sections: generated.body.sections,
            keyMoments: generated.body.keyMoments,
            contextLine: generated.body.contextLine,
            topic: generated.body.topic,
            attendees: scored.attendees ?? null,
            newcomers: scored.newcomers ?? 0,
            duration,
            holdReason,
            newVersionHold: versionHold,
          },
          trx as CoachReportsWriter,
        );
        await trx
          .updateTable("coach_intake_sessions")
          .set({
            scoring_batch_id: null,
            scoring_batch_sent_at: null,
            transcript_checked_at: sql`NOW()`,
          })
          .where("source_session_id", "=", session.source_session_id)
          .execute();
        await this.scoring.persistDimensions(
          report.reportId,
          dimensions,
          trx as CoachReportsWriter,
          scored.producedBy,
        );
        await applyFirstLessonDetection(
          trx as CoachReportsWriter,
          report.reportId,
          scored.firstLessonLine ?? null,
        );
        await rescoreReport(trx as CoachReportsWriter, report.reportId);
        return report;
      })
      .catch((error: unknown) => {
        if (error instanceof AttributionChangedError) return error;
        throw error;
      });
    if (published instanceof AttributionChangedError) {
      return {
        sourceSessionId: session.source_session_id,
        outcome: "attribution-changed",
        detail: published.message,
      };
    }

    const displaced = await conn
      .selectFrom("coach_intake_sessions")
      .select("fallback_of")
      .where("source_session_id", "=", session.source_session_id)
      .executeTakeFirst();
    if (displaced?.fallback_of)
      return {
        sourceSessionId: session.source_session_id,
        outcome: "scored-awaiting-review",
        reportId: published.reportId,
        detail: DISPLACED_HOLD,
      };

    if (published.holdReason) {
      return {
        sourceSessionId: session.source_session_id,
        outcome: "scored-awaiting-review",
        reportId: published.reportId,
        detail: published.holdReason,
      };
    }

    if (session.parallel_run || shadow || !coachPipelineLive()) {
      return {
        sourceSessionId: session.source_session_id,
        outcome: "scored-awaiting-review",
        reportId: published.reportId,
        detail: shadow ? NOTETAKER_SHADOW_HOLD : PARALLEL_RUN_HOLD,
      };
    }

    if (!this.delivery) {
      await conn
        .updateTable("coach_intake_sessions")
        .set({
          state: "delivery_pending",
          hold_reason: NO_MAILER_HOLD,
          hold_kind: "no-mailer",
          updated_at: sql`NOW()`,
        })
        .where("source_session_id", "=", session.source_session_id)
        .where("state", "=", "scored")
        .execute();
      return {
        sourceSessionId: session.source_session_id,
        outcome: "scored-awaiting-review",
        reportId: published.reportId,
        detail: NO_MAILER_HOLD,
      };
    }

    const result = await this.delivery.deliver({
      reportId: published.reportId,
      evidence: await storedEvidence(this.db, published.reportId),
    });
    return deliveryOutcome(
      session.source_session_id,
      published.reportId,
      result,
    );
  }
}

function deliveryOutcome(
  sourceSessionId: string,
  reportId: string,
  result: DeliveryResult,
): PipelineResult {
  if (result.delivered) {
    return { sourceSessionId, outcome: "scored-and-delivered", reportId };
  }
  return {
    sourceSessionId,
    outcome:
      result.refusal === "governance-blocked" ||
      result.refusal === "cold-recall-improvement"
        ? "delivery-blocked"
        : "delivery-failed",
    reportId,
    detail:
      result.violations?.map((v) => v.rule).join(", ") ??
      result.coldRecall?.join("; ") ??
      result.refusal,
  };
}
