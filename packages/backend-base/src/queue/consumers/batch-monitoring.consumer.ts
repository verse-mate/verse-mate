import type { Job, Queue } from "bullmq";
import { db } from "database";
import { BatchOperationService } from "../../admin/services/batch-operations.service";
import { NO_ANSWER_FOR_HOURS } from "../../admin/services/batch-parts";
import {
  BATCH_MONITORING_QUEUE,
  batchMonitoringQueue,
} from "../batch-monitoring.queue";
import { batchProcessingQueue } from "../batch-processing.queue";

const MINUTE = 60 * 1000;
const EVERY = 5 * MINUTE;
const LONGEST_WAIT = 60 * MINUTE;
const MOST_MISSED = 10;
const UNFINISHED = ["validating", "in_progress", "finalizing", "cancelling"];
const PARENT_ENDS = ["completed", "failed", "cancelled", "partial_failure"];

interface Followed {
  batchId: string;
  isParent?: boolean;
  missed?: number;
}

type Service = Pick<
  BatchOperationService,
  "monitorBibleBatch" | "getBatchSummary" | "checkBatch" | "giveUpOn"
>;

const waitAfter = (missed: number) =>
  Math.min(MINUTE * 2 ** (missed - 1), LONGEST_WAIT);

export const following =
  (service: Service, queue: Pick<Queue, "add">) =>
  async ({ data }: Pick<Job<Followed>, "data">) => {
    const { batchId, missed = 0 } = data;
    const isParent = data.isParent || batchId.startsWith("parent-");
    const again = (delay: number, missedNow: number) =>
      queue.add(
        BATCH_MONITORING_QUEUE,
        { batchId, isParent, missed: missedNow },
        {
          jobId: `${batchId}-${Date.now()}`,
          delay,
          removeOnComplete: true,
          removeOnFail: 100,
        },
      );

    if (isParent) {
      const parentId = Number(batchId.replace("parent-", ""));
      if (Number.isNaN(parentId)) return;
      try {
        const { success, noAnswer } = await service.monitorBibleBatch(parentId);
        if (!success && !noAnswer) return;
        const { aggregate_status } = await service.getBatchSummary(parentId);
        if (!noAnswer && PARENT_ENDS.includes(aggregate_status)) return;
      } catch (error) {
        console.error(`[BATCH_MONITORING] ${batchId} was not checked:`, error);
      }
      await again(EVERY, 0);
      return;
    }

    const status = await service.checkBatch(batchId);
    if (UNFINISHED.includes(status)) await again(EVERY, 0);
    if (status !== "no answer") return;
    if (missed + 1 >= MOST_MISSED)
      await service.giveUpOn(batchId, NO_ANSWER_FOR_HOURS);
    else await again(waitAfter(missed + 1), missed + 1);
  };

export const batchMonitoringConsumer = (job: Job<Followed>) =>
  following(
    new BatchOperationService(db, batchMonitoringQueue, batchProcessingQueue),
    batchMonitoringQueue,
  )(job);
