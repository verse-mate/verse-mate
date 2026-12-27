import type { Job } from "bullmq";
import type { BatchOperationService } from "../../admin/services/batch-operations.service";
import { NOT_SAVED } from "../../admin/services/batch-parts";

interface Written {
  batchId: string;
  outputFileId?: string;
}

type SaveJob = Pick<Job<Written>, "data" | "attemptsMade"> & {
  opts: { attempts?: number };
};

export const saving =
  (service: Pick<BatchOperationService, "processBatch" | "giveUpOn">) =>
  async ({ data, attemptsMade, opts }: SaveJob) => {
    const { batchId, outputFileId } = data;
    try {
      await service.processBatch(batchId, outputFileId);
    } catch (error) {
      if (attemptsMade + 1 >= (opts.attempts ?? 1))
        await service.giveUpOn(batchId, NOT_SAVED);
      throw error;
    }
  };
