import { Worker } from "bullmq";
import { db as Database } from "database";

import { EmailNotificationConsumer } from "../queue/consumers/email-notification.consumer";
import { getAiProvider } from "../shared/ai";
import bullmqRedisConnection from "../shared/bullmq-redis";
import { CoachArchiveService } from "./coach-archive.service";
import {
  reconcileClassMeetings,
  tieWaitingCopies,
} from "./coach-class-meeting";
import {
  COACH_INTAKE_DEFAULT_CRON,
  COACH_INTAKE_JOB,
  COACH_INTAKE_QUEUE,
  type CoachIntakeJobData,
  coachIntakeQueue,
} from "./coach-intake.queue";
import { CoachIntakeService } from "./coach-intake.service";
import { alertNotetakerFailures } from "./coach-notetaker-alert.service";
import { CoachNotetakerIntakeService } from "./coach-notetaker-intake.service";
import {
  CoachPipelineService,
  type PipelineResult,
} from "./coach-pipeline.service";
import { CoachRetentionService } from "./coach-retention.service";
import { CoachRetrievalService } from "./coach-retrieval.service";
import { NOTETAKER_SOURCE } from "./coach-session-state";
import { speechToText } from "./coach-transcribe.service";
import { CoachUploadMediaService, ffprobe } from "./coach-upload-media.service";
import { botClassKey } from "./coach-upload.service";
import type { CoachMailer } from "./coach.service";
import {
  type FirefliesDetailClient,
  HttpFirefliesClient,
} from "./fireflies.client";
import { firefliesConfigured } from "./fireflies.config";
import {
  NotetakerExportsClient,
  type NotetakerShadowConfig,
  notetakerArchiveDeps,
  notetakerGatewayConfig,
  notetakerHoldHours,
  notetakerLiveConfig,
  notetakerShadowConfig,
} from "./notetaker-exports.client";
import type { CoachReportsWriter } from "./repository/coach-reports.repository";

/**
 * Recordings the shadow fetches per tick, against the bot's 20. Each can take
 * minutes from the gateway, and one tick runs at a time.
 */
export const NOTETAKER_SWEEP_LIMIT = 3;

/**
 * The coaching pipeline's clock (change: port-coach-pipeline, task 4.3).
 *
 * This replaces the 30-minute systemd timer on the retired host, and it is the
 * whole point of the port: after it, **no step depends on a machine outside
 * VerseMate**, and nothing in the pipeline holds a credential that can write to
 * production source control.
 *
 * Four phases per tick, in order, each feeding the next so a session observed
 * this tick can reach a delivered report in the same run rather than waiting
 * thirty minutes per stage:
 *
 *   1. observe new sessions          (CoachIntakeService)
 *   2. retrieve and retain material  (CoachRetrievalService -> CoachArchiveService)
 *   3. score, publish, deliver       (CoachPipelineService)
 *   4. prune what retention bounds   (CoachRetentionService)
 *
 * Phase 3 is why this comment changed. It did not exist: the worker ran phases
 * 1 and 2 and stopped, so scoring, publishing, delivery and frame extraction
 * were unreachable code and recordings were retrieved, stored and paid for
 * without a report ever being produced.
 *
 * With COACH_NOTETAKER_LIVE on, the notetaker's exports are a second recording
 * bot: observed, retrieved with the same budget and scored in the same phase 3
 * as Fireflies sessions, and delivered the same way. Between the phases the
 * copies of one class meeting are reconciled (coach-class-meeting.ts), so
 * only one of them becomes the report.
 *
 * With COACH_NOTETAKER_SHADOW on (and the live switch off), phases 1 to 3 run
 * once more for the notetaker's exports, AFTER the leaders' phase 3: the
 * shadow's downloads and scoring never stand between a leader and their
 * report. A few recordings per tick at most, so a slow gateway cannot hold the
 * next tick up for long. They are counted apart under `notetaker`, so the
 * counts above stay the leaders' own, and nothing of theirs is ever delivered.
 */

export interface CoachIntakeRunResult {
  skipped?: "no-credential";
  observed: number;
  alreadySeen: number;
  unresolved: number;
  floorSkipped: number;
  retrievalAttempted: number;
  retained: number;
  held: number;
  retrievalFailed: number;
  uploadsProcessed?: number;
  /** Phase 3: sessions carried through to a report. */
  delivered: number;
  awaitingReview: number;
  scoringInBatch: number;
  pipelineFailed: number;
  /** Phase 4: recordings pruned past the per-leader bound. */
  pruned: number;
  /** The live notetaker's own counts, present only while the live switch is on. */
  live?: {
    observed: number;
    alreadySeen: number;
    unresolved: number;
    beforeSince: number;
    floorSkipped: number;
    retrievalAttempted: number;
    retained: number;
    held: number;
    retrievalFailed: number;
    waitingForNotetaker: number;
    alerted: number;
  };
  /** The notetaker shadow, present only while it is on. */
  notetaker?: {
    observed: number;
    alreadySeen: number;
    unresolved: number;
    beforeSince: number;
    retrievalAttempted: number;
    retained: number;
    held: number;
    retrievalFailed: number;
    /** Scored and kept for the comparison; never sent. */
    scored: number;
    scoringInBatch: number;
    scoringFailed: number;
  };
}

async function liveCopiesPending(): Promise<boolean> {
  const row = await Database.getOrCreateConnection()
    .selectFrom("coach_intake_sessions")
    .select("source_session_id")
    .where("source", "=", NOTETAKER_SOURCE)
    .where("shadow", "=", false)
    .where("state", "in", ["observed", "held", "retained"])
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * One tick, as a plain function.
 *
 * Exported so a test can RUN it. It used to be an anonymous argument to the
 * Worker constructor, which is why the tests that covered it read this file as
 * text and matched regexes against it: they asserted that the source contains
 * `firefliesConfigured()`, not that a missing credential actually skips.
 */
export interface CoachIntakeTickDeps {
  notetakerClient: (cfg: NotetakerShadowConfig) => FirefliesDetailClient;
  pipeline: (
    client: FirefliesDetailClient,
    mailer: CoachMailer | null,
    notetaker?: FirefliesDetailClient,
  ) => Pick<CoachPipelineService, "run">;
}

const TICK_DEPS: CoachIntakeTickDeps = {
  notetakerClient: (cfg) => new NotetakerExportsClient(cfg),
  pipeline: (client, mailer, notetaker) =>
    new CoachPipelineService(Database, client, mailer, { notetaker }),
};

export async function runCoachIntakeTick(
  deps: Partial<CoachIntakeTickDeps> = {},
): Promise<CoachIntakeRunResult> {
  const { notetakerClient, pipeline: pipelineFor } = {
    ...TICK_DEPS,
    ...deps,
  };
  const configured = firefliesConfigured();
  if (!configured)
    console.error(
      "[COACH-INTAKE] FIREFLIES_API_KEY is not set; recording-bot intake cannot run, uploads still do",
    );
  const client = new HttpFirefliesClient();

  let uploads = 0;
  try {
    uploads = (
      await new CoachUploadMediaService(Database, undefined, {
        probe: ffprobe,
        transcriber: speechToText(getAiProvider()),
      }).process()
    ).length;
  } catch (error) {
    console.error("[COACH-INTAKE] upload phase failed:", error);
  }

  let poll = { observed: 0, alreadySeen: 0, unresolved: 0, floorSkipped: 0 };
  let sweep = { attempted: 0, retained: 0, held: 0, failed: 0 };
  if (configured) {
    try {
      poll = await new CoachIntakeService(Database, client).poll();
    } catch (error) {
      console.error("[COACH-INTAKE] poll phase failed:", error);
    }
  }

  const live = notetakerLiveConfig();
  const shadow = live ? null : notetakerShadowConfig();
  const gateway =
    live ?? ((await liveCopiesPending()) ? notetakerGatewayConfig() : null);
  const liveClient = gateway ? notetakerClient(gateway) : null;
  let livePoll = {
    observed: 0,
    alreadySeen: 0,
    unresolved: 0,
    beforeSince: 0,
    floorSkipped: 0,
  };
  let liveSweep = { attempted: 0, retained: 0, held: 0, failed: 0 };
  let waitingForNotetaker = 0;
  let alerts = { alerted: 0, failed: 0 };
  if (liveClient && live) {
    try {
      livePoll = {
        ...livePoll,
        ...(await new CoachNotetakerIntakeService(
          Database,
          liveClient,
          live.since,
          true,
        ).poll()),
      };
    } catch (error) {
      console.error("[COACH-NOTETAKER] poll phase failed:", error);
    }
    try {
      waitingForNotetaker = await tieWaitingCopies(Database, {
        holdHours: notetakerHoldHours(),
        linkOf: async (id) =>
          (await client.getTranscript(id, null))?.meeting_link ?? null,
        classKeyOf: (session) =>
          botClassKey(
            Database.getOrCreateConnection() as unknown as CoachReportsWriter,
            session,
          ),
      });
    } catch (error) {
      console.error("[COACH-NOTETAKER] class tie failed:", error);
    }
  }
  const reconcile = async () => {
    try {
      await reconcileClassMeetings(Database, { live: live !== null });
    } catch (error) {
      console.error("[COACH-NOTETAKER] reconcile failed:", error);
    }
  };
  await reconcile();

  if (configured) {
    try {
      sweep = await new CoachRetrievalService(
        Database,
        new CoachArchiveService(Database, client),
      ).sweep();
    } catch (error) {
      console.error("[COACH-INTAKE] retrieval phase failed:", error);
    }
  }
  if (liveClient && gateway) {
    try {
      liveSweep = await new CoachRetrievalService(
        Database,
        new CoachArchiveService(
          Database,
          liveClient,
          notetakerArchiveDeps(gateway),
        ),
        NOTETAKER_SOURCE,
      ).sweep();
    } catch (error) {
      console.error("[COACH-NOTETAKER] retrieval phase failed:", error);
    }
  }
  await reconcile();

  const mailer = new EmailNotificationConsumer();
  let pipeline: PipelineResult[] = [];
  try {
    pipeline = await pipelineFor(client, mailer, liveClient ?? undefined).run(
      configured
        ? {}
        : { uploadsOnly: true, includeNotetaker: liveClient !== null },
    );
  } catch (error) {
    console.error("[COACH-INTAKE] pipeline phase failed:", error);
  }
  await reconcile();
  if (live) {
    try {
      alerts = await alertNotetakerFailures(Database, mailer);
    } catch (error) {
      console.error("[COACH-NOTETAKER] alert phase failed:", error);
    }
  }

  let shadowPoll = {
    observed: 0,
    alreadySeen: 0,
    unresolved: 0,
    beforeSince: 0,
  };
  let shadowSweep = { attempted: 0, retained: 0, held: 0, failed: 0 };
  let shadowScored: PipelineResult[] = [];
  if (shadow) {
    const exportsClient = notetakerClient(shadow);
    try {
      shadowPoll = await new CoachNotetakerIntakeService(
        Database,
        exportsClient,
        shadow.since,
      ).poll();
    } catch (error) {
      console.error("[COACH-NOTETAKER-SHADOW] poll phase failed:", error);
    }
    try {
      shadowSweep = await new CoachRetrievalService(
        Database,
        new CoachArchiveService(
          Database,
          exportsClient,
          notetakerArchiveDeps(shadow),
        ),
        NOTETAKER_SOURCE,
        NOTETAKER_SWEEP_LIMIT,
        true,
      ).sweep();
    } catch (error) {
      console.error("[COACH-NOTETAKER-SHADOW] retrieval phase failed:", error);
    }
    try {
      // No mailer: this run sends nothing whatever it scores.
      shadowScored = await pipelineFor(exportsClient, null).run({
        shadow: "only",
      });
    } catch (error) {
      console.error("[COACH-NOTETAKER-SHADOW] pipeline phase failed:", error);
    }
  }

  let pruned = 0;
  try {
    pruned = (await new CoachRetentionService(Database).prune()).deleted;
  } catch (error) {
    console.error("[COACH-INTAKE] retention phase failed:", error);
  }

  return {
    ...(configured ? {} : { skipped: "no-credential" as const }),
    observed: poll.observed,
    alreadySeen: poll.alreadySeen,
    unresolved: poll.unresolved,
    floorSkipped: poll.floorSkipped,
    retrievalAttempted: sweep.attempted,
    retained: sweep.retained,
    held: sweep.held,
    retrievalFailed: sweep.failed,
    uploadsProcessed: uploads,
    delivered: pipeline.filter((p) => p.outcome === "scored-and-delivered")
      .length,
    awaitingReview: pipeline.filter(
      (p) => p.outcome === "scored-awaiting-review",
    ).length,
    scoringInBatch: pipeline.filter((p) => p.outcome === "scoring-in-batch")
      .length,
    pipelineFailed: pipeline.filter((p) =>
      ["scoring-failed", "delivery-blocked", "delivery-failed"].includes(
        p.outcome,
      ),
    ).length,
    pruned,
    ...(live
      ? {
          live: {
            ...livePoll,
            retrievalAttempted: liveSweep.attempted,
            retained: liveSweep.retained,
            held: liveSweep.held,
            retrievalFailed: liveSweep.failed,
            waitingForNotetaker,
            alerted: alerts.alerted,
          },
        }
      : {}),
    ...(shadow
      ? {
          notetaker: {
            ...shadowPoll,
            retrievalAttempted: shadowSweep.attempted,
            retained: shadowSweep.retained,
            held: shadowSweep.held,
            retrievalFailed: shadowSweep.failed,
            scored: shadowScored.filter(
              (p) => p.outcome === "scored-awaiting-review",
            ).length,
            scoringInBatch: shadowScored.filter(
              (p) => p.outcome === "scoring-in-batch",
            ).length,
            scoringFailed: shadowScored.filter(
              (p) => p.outcome === "scoring-failed",
            ).length,
          },
        }
      : {}),
  };
}

/**
 * Worker options, exported so the test asserts the VALUES rather than matching
 * a regex against this file's text.
 */
export const COACH_INTAKE_WORKER_OPTIONS = {
  // One at a time: two concurrent ticks would poll the same window and race on
  // the same sessions. The dedupe would hold, but the provider quota would be
  // spent twice for nothing.
  concurrency: 1,
  // The plugin starts it, the way every other worker here is started.
  autorun: false,
} as const;

export const coachIntakeWorker = new Worker<
  CoachIntakeJobData,
  CoachIntakeRunResult
>(COACH_INTAKE_QUEUE, () => runCoachIntakeTick(), {
  connection: bullmqRedisConnection,
  ...COACH_INTAKE_WORKER_OPTIONS,
});

coachIntakeWorker.on("completed", (job) => {
  const r = job?.returnvalue;
  const liveLine = r?.live
    ? ` live: observed=${r.live.observed} retained=${r.live.retained} failed=${r.live.retrievalFailed} waiting=${r.live.waitingForNotetaker} alerted=${r.live.alerted}`
    : "";
  const shadowLine = r?.notetaker
    ? ` notetaker: observed=${r.notetaker.observed} retained=${r.notetaker.retained} failed=${r.notetaker.retrievalFailed} scored=${r.notetaker.scored} scoringFailed=${r.notetaker.scoringFailed}`
    : "";
  const shadow = `${liveLine}${shadowLine}`;
  if (r?.skipped) {
    console.error(
      `[COACH-INTAKE] job ${job?.id} skipped: ${r.skipped}${shadow}`,
    );
    return;
  }
  console.log(
    `[COACH-INTAKE] job ${job?.id} done: observed=${r?.observed} ` +
      `alreadySeen=${r?.alreadySeen} unresolved=${r?.unresolved} ` +
      `floorSkipped=${r?.floorSkipped} ` +
      `retained=${r?.retained} held=${r?.held} failed=${r?.retrievalFailed} ` +
      `delivered=${r?.delivered} awaitingReview=${r?.awaitingReview} ` +
      `scoringInBatch=${r?.scoringInBatch} ` +
      `pipelineFailed=${r?.pipelineFailed} pruned=${r?.pruned}${shadow}`,
  );
});

coachIntakeWorker.on("failed", (job, err) => {
  console.error(`[COACH-INTAKE] job ${job?.id} failed:`, err);
});

export async function registerCoachIntakeCron(): Promise<void> {
  const pattern = process.env.COACH_INTAKE_CRON ?? COACH_INTAKE_DEFAULT_CRON;
  await coachIntakeQueue.add(
    COACH_INTAKE_JOB,
    {},
    {
      repeat: { pattern },
      removeOnComplete: { count: 20 },
      removeOnFail: 50,
    },
  );
  console.log(`[COACH-INTAKE] repeatable job registered (cron: ${pattern})`);
}
