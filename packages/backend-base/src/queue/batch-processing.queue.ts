// packages/backend-base/src/queue/batch-processing.queue.ts
import { Queue } from "bullmq";
import bullmqRedisConnection from "../shared/bullmq-redis";

export const BATCH_PROCESSING_QUEUE = "batch-processing";

export const batchProcessingQueue = new Queue(BATCH_PROCESSING_QUEUE, {
  connection: bullmqRedisConnection,
});

export const onceFor = (batchId: string) => ({
  jobId: `process-${batchId}`,
  attempts: 5,
  backoff: { type: "exponential", delay: 60_000 },
  removeOnComplete: true,
  removeOnFail: true,
});
