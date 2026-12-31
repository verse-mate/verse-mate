import { jwt as ElysiaJwt } from "@elysiajs/jwt";
import { db as Database } from "database";
import { Elysia, ElysiaCustomStatusResponse } from "elysia";
import { ApiError, UnreportedError } from "../common/errors";

import { answerError, isRouteNotFound } from "../common/error-handler";
import { hourlyLimit } from "../observability/hourly-limit";
import { type TimedWorker, watchJobs } from "../observability/job-timing";
import { serverRecords } from "../observability/server-records";
import { batchMonitoringQueue } from "../queue/batch-monitoring.queue";
import { EmailNotificationConsumer } from "../queue/consumers/email-notification.consumer";
import { batchMonitoringWorker } from "../queue/queue";
import {
  type ExitAfterReport,
  type ReportError,
  type WatchedWorker,
  failStartup,
  watchWorkerErrors,
} from "./background-errors";
import bullmqRedisConnection from "./bullmq-redis";
import { type Logger, PosthogService } from "./posthog.service";
import redisClient from "./redis-client";
import { signingSecret } from "./signing-secret";

export type cache = typeof redisClient;

export type db = typeof Database;

export type Conn = ReturnType<db["getOrCreateConnection"]>;

const jwt = ElysiaJwt({
  name: "jwt",
  secret: signingSecret(),
  // Per spec feat-auth-platform br-auth-001 (D-005): access token IS the
  // persistent session token; refresh tokens eliminated. Backend Redis cache
  // validates every token so server-side logout immediately revokes regardless
  // of JWT expiry. 90-day TTL matches what the prior refresh-token lifespan
  // enabled, while keeping single-token simplicity.
  exp: "90d",
});

export type JWT = (typeof jwt)["decorator"]["jwt"];

// Simple console-based logger that matches the Logger interface
const logger: Logger = {
  child: ({ component }: { component: string }) => ({
    ...logger,
    warn: (message: string, ...args: unknown[]) =>
      console.warn(`[${component}]`, message, ...args),
    error: (error: unknown) => console.error(`[${component}]`, error),
  }),
  warn: (message: string, ...args: unknown[]) =>
    console.warn("[Logger]", message, ...args),
  error: (error: unknown) => console.error("[Logger]", error),
};

// Initialize PostHog service
const posthogService = new PosthogService({ logger });

export const reportBackgroundError: ReportError = (error, context) => {
  posthogService.captureException(error, undefined, context);
};

export const serverRecord = serverRecords(posthogService);

const JOBS_PER_HOUR = 75;
const RESERVED_JOBS = { failed: 25 };

export const jobLimit = hourlyLimit(JOBS_PER_HOUR, RESERVED_JOBS);

const recordJobs = (worker: TimedWorker) =>
  watchJobs(worker, (attempt) => {
    if (
      serverRecord.enabled() &&
      jobLimit.admit(attempt.ok ? undefined : "failed")
    )
      serverRecord.record("job_run", attempt);
  });

const FLUSH_TIMEOUT_MS = 5_000;

export const flushErrorReports = () =>
  posthogService.disconnect(FLUSH_TIMEOUT_MS).catch((error: unknown) => {
    console.error("Error reports were not all sent:", error);
  });

export const exitOnFailure: ExitAfterReport = {
  report: reportBackgroundError,
  flush: flushErrorReports,
  exit: (code) => process.exit(code),
};

/**
 * Helper to extract user ID from bearer token without requiring auth guard
 * Used in global error handler to add user context to exceptions
 */
async function maybeCurrentUserId({
  bearer: token,
  jwt: jwtVerifier,
}: {
  bearer: string | undefined;
  jwt: JWT;
}): Promise<string | null> {
  if (!token) return null;

  try {
    const payload = await jwtVerifier.verify(token);
    if (!payload || typeof payload !== "object" || !payload.sub) {
      return null;
    }
    return payload.sub;
  } catch {
    return null;
  }
}

// const storage = new ObjectStorageService();

const answeredErrors = new Elysia({ name: "answered-errors" }).onError(
  { as: "global" },
  ({ code, error, path, set }) =>
    answerError(withoutIds(path), code, error, set),
);

const BEARER_PREFIX = "Bearer ";

const ANSWERED_REFUSALS = new Set([401, 403, 429]);

const UUIDS = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;

const INVITATION_CODE = /(\/invitations\/)[^/]+/g;

const withoutIds = (path: string) =>
  path.replace(UUIDS, ":id").replace(INVITATION_CODE, "$1:code");

const setup = new Elysia({ name: "shared" })
  .derive({ as: "global" }, ({ headers: { authorization } }) => ({
    bearer: authorization?.startsWith(BEARER_PREFIX)
      ? authorization.slice(BEARER_PREFIX.length)
      : undefined,
  }))
  .use(jwt)
  .state("db", Database)
  .state("cache", redisClient)
  .state("notification", new EmailNotificationConsumer())
  .state("batchMonitoringQueue", batchMonitoringQueue)
  .decorate("posthog", posthogService)
  .onError(
    { as: "global" },
    async ({ bearer: bearerToken, jwt: jwtVerifier, error, code, path }) => {
      if (
        code === "NOT_FOUND" &&
        (error instanceof ApiError || isRouteNotFound(error))
      )
        return;
      if (error instanceof UnreportedError) return;
      if (
        error instanceof ElysiaCustomStatusResponse &&
        ANSWERED_REFUSALS.has(error.code)
      )
        return;
      if (
        !(error instanceof Error) &&
        (error as { status?: unknown }).status === 429
      )
        return;
      if (
        error instanceof ApiError &&
        (error.status === 401 || error.status === 403)
      )
        return;

      const distinctId = await maybeCurrentUserId({
        bearer: bearerToken,
        jwt: jwtVerifier,
      });
      const reported =
        code === "VALIDATION"
          ? new Error(
              `validation failed on ${error.type} ${error.valueError?.path ?? ""}`.trim(),
            )
          : error;
      posthogService.captureException(reported, distinctId ?? "anonymous", {
        code,
        $current_url: withoutIds(path),
      });
    },
  )
  .use(answeredErrors as unknown as Elysia);

import { audioCleanupQueue } from "../bible/audio/audio-cleanup.queue";
import {
  audioCleanupWorker,
  registerAudioCleanupCron,
} from "../bible/audio/audio-cleanup.worker";
import { audioGenerationQueue } from "../bible/audio/audio-generation.queue";
import { audioGenerationWorker } from "../bible/audio/audio-generation.worker";
import { versePopularityQueue } from "../bible/search/verse-popularity.queue";
import {
  registerVersePopularityCron,
  versePopularityWorker,
} from "../bible/search/verse-popularity.worker";
import { coachIntakeQueue } from "../coach/coach-intake.queue";
import {
  coachIntakeWorker,
  registerCoachIntakeCron,
} from "../coach/coach-intake.worker";
import {
  coachMondayReminderQueue,
  coachMondayReminderWorker,
  registerCoachMondayReminderCron,
} from "../coach/coach-monday-reminder.worker";
import { coachMonthlyQueue } from "../coach/coach-monthly.queue";
import {
  coachMonthlyWorker,
  registerCoachMonthlyCron,
} from "../coach/coach-monthly.worker";
import { coachNotetakerRetrievalQueue } from "../coach/coach-notetaker-retrieval.queue";
import { coachNotetakerRetrievalWorker } from "../coach/coach-notetaker-retrieval.worker";
import { coachReminderQueue } from "../coach/coach-reminder.queue";
import {
  coachReminderWorker,
  registerCoachReminderCron,
} from "../coach/coach-reminder.worker";
import { moderationQueue } from "../moderation/moderation.queue";
import {
  moderationWorker,
  registerModerationUpkeep,
} from "../moderation/moderation.worker";
import { verseNotificationQueue } from "../notifications/verse-notification.queue";
import {
  registerVerseNotificationCron,
  verseNotificationWorker,
} from "../notifications/verse-notification.worker";
import { friendNoticesQueue } from "../plan-groups/notices/notice-jobs";
import { friendNoticesWorker } from "../plan-groups/notices/notice-worker";
import { batchProcessingQueue } from "../queue/batch-processing.queue";
import { batchProcessingWorker } from "../workers/batch-processing.worker";
import { imageMigrator, waitForMigrations } from "./migration-wait";
import { type WorkerRole, runsWorkers, workerRole } from "./worker-role";

export interface QueueWorkerEntry {
  name: string;
  worker: WatchedWorker &
    TimedWorker & { isRunning(): boolean; run(): unknown };
  registerCron?: () => Promise<unknown>;
}

export const QUEUE_WORKERS: QueueWorkerEntry[] = [
  { name: "Monitoring", worker: batchMonitoringWorker },
  { name: "Processing", worker: batchProcessingWorker },
  { name: "Audio generation", worker: audioGenerationWorker },
  {
    name: "Audio cleanup",
    worker: audioCleanupWorker,
    registerCron: registerAudioCleanupCron,
  },
  {
    name: "Verse popularity",
    worker: versePopularityWorker,
    registerCron: registerVersePopularityCron,
  },
  {
    name: "Verse notification",
    worker: verseNotificationWorker,
    registerCron: registerVerseNotificationCron,
  },
  {
    name: "Coach intake",
    worker: coachIntakeWorker,
    registerCron: registerCoachIntakeCron,
  },
  { name: "Coach notetaker retrieval", worker: coachNotetakerRetrievalWorker },
  {
    name: "Coach reminder",
    worker: coachReminderWorker,
    registerCron: registerCoachReminderCron,
  },
  {
    name: "Coach monthly",
    worker: coachMonthlyWorker,
    registerCron: registerCoachMonthlyCron,
  },
  {
    name: "Coach Monday reminder",
    worker: coachMondayReminderWorker,
    registerCron: registerCoachMondayReminderCron,
  },
  {
    name: "Moderation",
    worker: moderationWorker,
    registerCron: registerModerationUpkeep,
  },
  { name: "Friend notices", worker: friendNoticesWorker },
];

export async function startQueueWorkers(
  entries: QueueWorkerEntry[],
  report: ReportError,
): Promise<void> {
  for (const entry of entries) {
    if (entry.worker.isRunning()) {
      console.log(`[QUEUE] ${entry.name} worker already running`);
    } else {
      watchWorkerErrors(entry.worker, report);
      recordJobs(entry.worker);
      entry.worker.run();
      console.log(`[QUEUE] ${entry.name} worker started successfully`);
    }
    if (!entry.registerCron) continue;
    try {
      await entry.registerCron();
    } catch (error) {
      console.error(`[QUEUE] Failed to register ${entry.name} cron:`, error);
      report(error, { source: "cron", queue: entry.worker.name });
    }
  }
}

export interface BackgroundSteps {
  waitForMigrations(): Promise<void>;
  startWorkers(): Promise<void>;
  resumeBatchMonitoring(): Promise<void>;
}

export async function startBackgroundWork(
  role: WorkerRole,
  steps: BackgroundSteps,
): Promise<void> {
  if (!runsWorkers(role)) {
    console.log(`[QUEUE] No BullMQ workers in this process (role: ${role})`);
    return;
  }
  if (role === "worker") await steps.waitForMigrations();
  console.log(`[QUEUE] Starting BullMQ workers (role: ${role})...`);
  await steps.startWorkers();
  await steps.resumeBatchMonitoring();
}

export async function resumeActiveBatchMonitoring(): Promise<void> {
  console.log("[QUEUE] Checking for existing active batches to monitor...");
  try {
    const activeBatches = await Database.getOrCreateConnection()
      .selectFrom("batch_jobs")
      .where("status", "not in", [
        "completed",
        "failed",
        "cancelled",
        "expired",
        "partial_failure",
      ])
      .select(["openai_batch_id", "model"])
      .execute();

    if (activeBatches.length > 0) {
      console.log(
        `[QUEUE] Found ${activeBatches.length} active batches, starting monitoring...`,
      );

      for (const batch of activeBatches) {
        if (batch.openai_batch_id) {
          console.log(
            `[QUEUE] Queuing monitoring for batch ${batch.openai_batch_id}`,
          );
          await batchMonitoringQueue.add(
            "batch-monitoring",
            { batchId: batch.openai_batch_id, model: batch.model },
            {
              jobId: `${batch.openai_batch_id}-startup-${Date.now()}`,
              delay: 10000,
              removeOnComplete: true,
              removeOnFail: 100,
            },
          );
        }
      }

      console.log(
        `[QUEUE] Successfully queued monitoring for ${activeBatches.length} active batches`,
      );
    } else {
      console.log("[QUEUE] No active batches found to monitor");
    }
  } catch (error) {
    console.error("[QUEUE] Error checking for active batches:", error);
    reportBackgroundError(error, {
      source: "startup",
      step: "batch monitoring",
    });
  }
}

export function startBackgroundOrExit(
  role: WorkerRole,
  steps: BackgroundSteps,
  onFailure: ExitAfterReport,
): Promise<void> {
  return startBackgroundWork(role, steps).catch((error) =>
    failStartup(error, onFailure),
  );
}

setup.onStart(() => {
  startBackgroundOrExit(
    workerRole(),
    {
      waitForMigrations: () =>
        waitForMigrations(imageMigrator(Database.getOrCreateConnection())),
      startWorkers: () =>
        startQueueWorkers(QUEUE_WORKERS, reportBackgroundError),
      resumeBatchMonitoring: resumeActiveBatchMonitoring,
    },
    exitOnFailure,
  );
});

setup.onStop(async () => {
  console.log("onStop on shared plugin");
  await flushErrorReports();
  Database.closeConnection();
  redisClient.disconnect();
  bullmqRedisConnection.disconnect();
  batchMonitoringQueue.close();
  batchMonitoringWorker.close();
  batchProcessingQueue.close();
  batchProcessingWorker.close();
  audioGenerationQueue.close();
  audioGenerationWorker.close();
  audioCleanupQueue.close();
  audioCleanupWorker.close();
  versePopularityQueue.close();
  versePopularityWorker.close();
  verseNotificationQueue.close();
  verseNotificationWorker.close();
  coachIntakeQueue.close();
  coachIntakeWorker.close();
  coachNotetakerRetrievalQueue.close();
  coachNotetakerRetrievalWorker.close();
  coachReminderQueue.close();
  coachReminderWorker.close();
  coachMonthlyQueue.close();
  coachMonthlyWorker.close();
  coachMondayReminderQueue.close();
  coachMondayReminderWorker.close();
  friendNoticesQueue.close();
  friendNoticesWorker.close();
  moderationQueue.close();
  moderationWorker.close();
});

export default setup;
