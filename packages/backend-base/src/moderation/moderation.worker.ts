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
  moderationQueue,
  pauseBefore,
  pauseByAge,
} from "./moderation.queue";
import { TeamNotices } from "./notices/team-notices";
import { ReportsService } from "./reports/reports.service";
import { Upkeep } from "./upkeep/upkeep";

export interface ModerationJob {
  name: ModerationJobName;
  data: ModerationJobData;
  timestamp: number;
  moveToDelayed(timestamp: number, token?: string): Promise<void>;
  updateData(data: ModerationJobData): Promise<void>;
}

type Parts = {
  check?: Pick<CommentCheck, "read">;
  jobs?: ModerationJobs;
  notices?: TeamNotices;
};

export async function runModerationJob(
  job: ModerationJob,
  token?: string,
  parts: Parts = {},
): Promise<void> {
  const { id, told } = job.data;
  if (job.name === "upkeep") return new Upkeep(Database, parts).run();
  if (!id) return;
  if (job.name === "notice")
    return (parts.notices ?? new TeamNotices(Database)).tell(id);
  const isReport = job.name === "check-report";
  const answer = isReport
    ? await new ReportsService(Database, redisClient, parts).checkReported(
        id,
        told,
      )
    : await new WaitingComments(Database, parts).checkAgain(id);
  if (answer === "settled") return;
  if (isReport) await job.updateData({ id, told: true });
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

const EVERY_15_MINUTES = "*/15 * * * *";

export async function registerModerationUpkeep(): Promise<void> {
  if (!new TeamNotices(Database).hasChannel)
    console.warn(
      "SLACK_MODERATION_CHANNEL_ID is not set: nobody is told when something waits in moderation",
    );
  await moderationQueue.add(
    "upkeep",
    {},
    { repeat: { pattern: EVERY_15_MINUTES } },
  );
}
