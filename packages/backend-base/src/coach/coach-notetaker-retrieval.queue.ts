import { Queue } from "bullmq";
import { db as Database } from "database";

import bullmqRedisConnection from "../shared/bullmq-redis";
import { NOTETAKER_SOURCE } from "./coach-session-state";

export const COACH_NOTETAKER_RETRIEVAL_QUEUE = "coach-notetaker-retrieval";
export const COACH_NOTETAKER_RETRIEVAL_JOB = "coach-notetaker-retrieval-run";

export type CoachNotetakerRetrievalJobData = Record<string, never>;

export const coachNotetakerRetrievalQueue =
  new Queue<CoachNotetakerRetrievalJobData>(COACH_NOTETAKER_RETRIEVAL_QUEUE, {
    connection: bullmqRedisConnection,
  });

export const COACH_NOTETAKER_RETRIEVAL_JOB_OPTIONS = {
  jobId: COACH_NOTETAKER_RETRIEVAL_JOB,
  removeOnComplete: true,
  removeOnFail: true,
} as const;

export async function startNotetakerRetrieval(): Promise<void> {
  await coachNotetakerRetrievalQueue.add(
    COACH_NOTETAKER_RETRIEVAL_JOB,
    {},
    COACH_NOTETAKER_RETRIEVAL_JOB_OPTIONS,
  );
}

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
