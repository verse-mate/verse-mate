import { type JobsOptions, Queue } from "bullmq";
import bullmqRedisConnection from "../shared/bullmq-redis";

export const MODERATION_QUEUE = "moderation";

export type ModerationJobName =
  | "check-comment"
  | "check-report"
  | "notice"
  | "upkeep";

export type ModerationJobData = { id?: string };

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const LONGEST_PAUSE_MS = 15 * MINUTE;
const TRIES_IN_A_DAY = 110;

export const pauseBefore = (attempt: number) =>
  Math.min(30 * SECOND * 2 ** (attempt - 1), LONGEST_PAUSE_MS);

export const RETRIES: Record<
  Exclude<ModerationJobName, "upkeep">,
  JobsOptions
> = {
  "check-comment": { attempts: TRIES_IN_A_DAY, delay: pauseBefore(1) },
  "check-report": { attempts: 6 },
  notice: { attempts: TRIES_IN_A_DAY },
};

export const moderationQueue = new Queue<ModerationJobData>(MODERATION_QUEUE, {
  connection: bullmqRedisConnection,
  defaultJobOptions: {
    backoff: { type: "custom" },
    removeOnComplete: true,
    removeOnFail: 50,
  },
});
