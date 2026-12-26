import { afterEach, describe, expect, it } from "bun:test";
import type { Queue } from "bullmq";
import { db } from "database";
import type { AiProvider } from "../../shared/ai";
import { BatchOperationService } from "./batch-operations.service";

const MODEL = "follow-test-model";
const connection = () => db.getOrCreateConnection();

const aBatch = async (more: object) => {
  const { id } = await connection()
    .insertInto("batch_jobs")
    .values({
      batch_type: "book",
      status: "in_progress",
      model: MODEL,
      bible_version: "NASB1995",
      explanation_types: [],
      ...more,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
};

const aWholeBible = async (...children: string[]) => {
  const parent = await aBatch({ batch_type: "bible" });
  for (const openai_batch_id of children)
    await aBatch({ parent_batch_id: parent, openai_batch_id });
  return parent;
};

const statusOf = async (id: number) =>
  (
    await connection()
      .selectFrom("batch_jobs")
      .where("id", "=", id)
      .select("status")
      .executeTakeFirstOrThrow()
  ).status;

const serviceWith = (ai: Partial<AiProvider>) => {
  const service = new BatchOperationService(db, {} as Queue, {} as Queue);
  (service as unknown as { _ai: Partial<AiProvider> })._ai = ai;
  return service;
};

const refuses = async () => {
  throw new Error("The provider is not answering");
};

describe("cancelling a batch of the whole Bible", () => {
  afterEach(async () => {
    await connection()
      .deleteFrom("batch_jobs")
      .where("model", "=", MODEL)
      .execute();
  });

  it("counts the ones the provider has begun to cancel, and stays followed until they end", async () => {
    const parent = await aWholeBible("follow-one", "follow-two");
    const service = serviceWith({
      batchesCancel: async (id) => ({ id, status: "cancelling" }) as any,
    });

    expect(await service.cancelBatch(String(parent))).toEqual({
      success: true,
      message: "Cancellation process initiated for 2 child batches.",
    });
    expect(await statusOf(parent)).toBe("cancelling");
  });

  it("does not say it was cancelled when the provider refused every one", async () => {
    const parent = await aWholeBible("follow-one", "follow-two");
    const service = serviceWith({ batchesCancel: refuses });

    expect(await service.cancelBatch(String(parent))).toEqual({
      success: false,
      message: "None of the child batches could be cancelled.",
    });
  });
});

describe("following a batch of the whole Bible", () => {
  afterEach(async () => {
    await connection()
      .deleteFrom("batch_jobs")
      .where("model", "=", MODEL)
      .execute();
  });

  it("does not call it failed because the provider did not answer once", async () => {
    const parent = await aWholeBible("follow-one");
    const service = serviceWith({ batchesRetrieve: refuses });

    const { success } = await service.monitorBibleBatch(parent);

    expect(success).toBe(false);
    expect(await statusOf(parent)).toBe("in_progress");
  });
});
