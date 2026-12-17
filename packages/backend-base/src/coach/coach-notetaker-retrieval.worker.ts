import { Worker } from "bullmq";
import { db as Database } from "database";

import bullmqRedisConnection from "../shared/bullmq-redis";
import { CoachArchiveService } from "./coach-archive.service";
import {
  COACH_NOTETAKER_RETRIEVAL_QUEUE,
  type CoachNotetakerRetrievalJobData,
} from "./coach-notetaker-retrieval.queue";
import {
  CoachRetrievalService,
  type SweepResult,
} from "./coach-retrieval.service";
import { NOTETAKER_SOURCE } from "./coach-session-state";
import type { FirefliesDetailClient } from "./fireflies.client";
import {
  NotetakerExportsClient,
  type NotetakerShadowConfig,
  notetakerArchiveDeps,
  notetakerGatewayConfig,
  notetakerLiveConfig,
  notetakerShadowConfig,
} from "./notetaker-exports.client";

export const NOTETAKER_SWEEP_LIMIT = 3;

export async function liveCopiesPending(): Promise<boolean> {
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

export interface NotetakerRetrievalResult {
  live?: SweepResult;
  shadow?: SweepResult;
}

export async function runNotetakerRetrieval(
  notetakerClient: (cfg: NotetakerShadowConfig) => FirefliesDetailClient = (
    cfg,
  ) => new NotetakerExportsClient(cfg),
): Promise<NotetakerRetrievalResult> {
  const live = notetakerLiveConfig();
  const shadow = live ? null : notetakerShadowConfig();
  const gateway =
    live ?? ((await liveCopiesPending()) ? notetakerGatewayConfig() : null);
  const result: NotetakerRetrievalResult = {};
  if (gateway) {
    try {
      result.live = await new CoachRetrievalService(
        Database,
        new CoachArchiveService(
          Database,
          notetakerClient(gateway),
          notetakerArchiveDeps(gateway),
        ),
        NOTETAKER_SOURCE,
      ).sweep();
    } catch (error) {
      console.error("[COACH-NOTETAKER] retrieval phase failed:", error);
    }
  }
  if (shadow) {
    try {
      result.shadow = await new CoachRetrievalService(
        Database,
        new CoachArchiveService(
          Database,
          notetakerClient(shadow),
          notetakerArchiveDeps(shadow),
        ),
        NOTETAKER_SOURCE,
        NOTETAKER_SWEEP_LIMIT,
        true,
      ).sweep();
    } catch (error) {
      console.error("[COACH-NOTETAKER-SHADOW] retrieval phase failed:", error);
    }
  }
  return result;
}

export const COACH_NOTETAKER_RETRIEVAL_WORKER_OPTIONS = {
  concurrency: 1,
  autorun: false,
} as const;

export const coachNotetakerRetrievalWorker = new Worker<
  CoachNotetakerRetrievalJobData,
  NotetakerRetrievalResult
>(COACH_NOTETAKER_RETRIEVAL_QUEUE, () => runNotetakerRetrieval(), {
  connection: bullmqRedisConnection,
  ...COACH_NOTETAKER_RETRIEVAL_WORKER_OPTIONS,
});

const counts = (name: string, s?: SweepResult) =>
  s
    ? ` ${name}: attempted=${s.attempted} retained=${s.retained} held=${s.held} failed=${s.failed}`
    : "";

coachNotetakerRetrievalWorker.on("completed", (job) => {
  const r = job?.returnvalue;
  console.log(
    `[COACH-NOTETAKER-RETRIEVAL] job ${job?.id} done:${counts("live", r?.live)}${counts("shadow", r?.shadow)}`,
  );
});

coachNotetakerRetrievalWorker.on("failed", (job, err) => {
  console.error(`[COACH-NOTETAKER-RETRIEVAL] job ${job?.id} failed:`, err);
});
