import { DelayedError, Worker } from "bullmq";
import { db as Database } from "database";
import bullmqRedisConnection from "../shared/bullmq-redis";
import redisClient from "../shared/redis-client";
import type { CommentCheck } from "./check/comment-check";
import { WaitingComments } from "./comments/waiting-comments";
import type { ModerationJobs } from "./moderation.jobs";
import {
  MODERATION_QUEUE,
  type ModerationJobData,
  type ModerationJobName,
  pauseBefore,
  pauseByAge,
} from "./moderation.queue";
import { ReportsService } from "./reports/reports.service";

export interface ModerationJob {
  name: ModerationJobName;
  data: ModerationJobData;
  timestamp: number;
  moveToDelayed(timestamp: number, token?: string): Promise<void>;
}

type Parts = { check?: Pick<CommentCheck, "read">; jobs?: ModerationJobs };

export async function runModerationJob(
  job: ModerationJob,
  token?: string,
  parts: Parts = {},
): Promise<void> {
  const { id } = job.data;
  if (!id) return;
  if (job.name === "check-report")
    return new ReportsService(Database, redisClient, parts).checkReported(id);
  if (job.name !== "check-comment") return;
  const answer = await new WaitingComments(Database, parts).checkAgain(id);
  if (answer === "settled") return;
  await job.moveToDelayed(
    Date.now() + pauseByAge(Date.now() - job.timestamp),
    token,
  );
  throw new DelayedError();
}

export const moderationWorker = new Worker<ModerationJobData>(
  MODERATION_QUEUE,
  (job, token) => runModerationJob(job as ModerationJob, token),
  {
    connection: bullmqRedisConnection,
    concurrency: 5,
    autorun: false,
    settings: { backoffStrategy: pauseBefore },
  },
);

moderationWorker.on("failed", (job, error) => {
  console.error(
    `[MODERATION] ${job?.name} ${job?.data.id} failed:`,
    error.message,
  );
});
