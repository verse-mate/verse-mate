import { Queue } from "bullmq";

import bullmqRedisConnection from "../shared/bullmq-redis";

export const COACH_NOTETAKER_RETRIEVAL_QUEUE = "coach-notetaker-retrieval";
export const COACH_NOTETAKER_RETRIEVAL_JOB = "coach-notetaker-retrieval-run";

export type CoachNotetakerRetrievalJobData = Record<string, never>;

export const coachNotetakerRetrievalQueue =
  new Queue<CoachNotetakerRetrievalJobData>(COACH_NOTETAKER_RETRIEVAL_QUEUE, {
    connection: bullmqRedisConnection,
  });

export async function startNotetakerRetrieval(): Promise<void> {
  await coachNotetakerRetrievalQueue.add(
    COACH_NOTETAKER_RETRIEVAL_JOB,
    {},
    {
      jobId: COACH_NOTETAKER_RETRIEVAL_JOB,
      removeOnComplete: true,
      removeOnFail: true,
    },
  );
}
