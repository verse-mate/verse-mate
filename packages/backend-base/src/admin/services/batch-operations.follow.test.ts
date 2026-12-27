import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { Queue } from "bullmq";
import { db } from "database";
import { APIError } from "openai";
import type { PromptRepository } from "../../bible/repository/prompt.repository";
import { ConflictError } from "../../common/errors";
import type { AiProvider } from "../../shared/ai";
import { BatchOperationService } from "./batch-operations.service";
import { NothingToWrite } from "./batch-parts";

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

const saved = (id: number) =>
  connection()
    .selectFrom("batch_jobs")
    .where("id", "=", id)
    .select(["status", "total_requests", "error_file_content"])
    .executeTakeFirst();

const statusOf = async (id: number) => (await saved(id))?.status;

const quietQueue = { add: async () => ({}) } as unknown as Queue;

const serviceWith = (ai: Partial<AiProvider>) => {
  const service = new BatchOperationService(db, quietQueue, quietQueue);
  (service as unknown as { _ai: Partial<AiProvider> })._ai = ai;
  return service;
};

const refuses = async () => {
  throw new Error("The provider is not answering");
};

const alreadyDone = async () => {
  throw new APIError(
    409,
    undefined,
    "Cannot cancel a batch with status 'completed'.",
    new Headers(),
  );
};

const cancelling = async (id: string) => ({ id, status: "cancelling" }) as any;

const one =
  (first: (id: string) => Promise<any>, others: (id: string) => Promise<any>) =>
  (id: string) =>
    id === "follow-one" ? first(id) : others(id);

type StartBook = (book: string, parent: number) => Promise<unknown>;

const translating = (start: StartBook, ai: Partial<AiProvider> = {}) => {
  const service = serviceWith(ai);
  spyOn(
    service as unknown as {
      createBookTranslateBatch: (...args: any[]) => Promise<unknown>;
    },
    "createBookTranslateBatch",
  ).mockImplementation((...args) => start(args[3], args[8]));
  return service;
};

const translateTheBible = (service: BatchOperationService) =>
  service.generateTranslateBatch(
    MODEL,
    null as unknown as string,
    "bible",
    "en",
    "pt",
    ["summary"],
  ) as Promise<any>;

const writesABook: StartBook = async (book, parent) => {
  await aBatch({ parent_batch_id: parent, openai_batch_id: `follow-${book}` });
  return { id: `follow-${book}` };
};

describe("creating a batch of the whole Bible", () => {
  afterEach(async () => {
    await connection()
      .deleteFrom("batch_jobs")
      .where("model", "=", MODEL)
      .execute();
  });

  it("names the books that did not start, with the reason a person can act on", async () => {
    const service = translating(async (book, parent) => {
      if (book === "Genesis")
        throw new ConflictError("No translation prompt is active.");
      if (book === "Exodus") throw new Error("connect ECONNREFUSED 10.0.0.4");
      if (book === "Leviticus") throw new NothingToWrite("Already written.");
      return writesABook(book, parent);
    });

    const answer = await translateTheBible(service);

    expect(answer.success).toBe(true);
    expect(answer.results.slice(0, 3)).toEqual([
      {
        success: false,
        name: "Genesis",
        bookId: 1,
        bookName: "Genesis",
        error: "No translation prompt is active.",
      },
      {
        success: false,
        name: "Exodus",
        bookId: 2,
        bookName: "Exodus",
        error: "It could not be started.",
      },
      {
        success: false,
        skipped: true,
        name: "Leviticus",
        bookId: 3,
        bookName: "Leviticus",
        error: "Already written.",
      },
    ]);
    expect(await saved(answer.parentBatchId)).toEqual({
      status: "validating",
      total_requests: 63,
      error_file_content:
        "Genesis: No translation prompt is active.\nExodus: It could not be started.",
    });
  });

  it("is failed when no book started", async () => {
    const answer = await translateTheBible(translating(refuses));

    expect(answer.success).toBe(false);
    expect(await saved(answer.parentBatchId)).toMatchObject({
      status: "failed",
      total_requests: 0,
    });
  });

  it("leaves nothing in the list when everything was already written", async () => {
    const answer = await translateTheBible(translating(async () => undefined));

    expect(answer.success).toBe(false);
    expect(answer.results.every(({ skipped }: any) => skipped)).toBe(true);
    expect(await saved(answer.parentBatchId)).toBeUndefined();
  });

  it("stops at the book it is on when someone cancels it", async () => {
    const asked: string[] = [];
    const service: BatchOperationService = translating(
      async (book, parent) => {
        const batch = await writesABook(book, parent);
        if (book === "Exodus") await service.cancelBatch(String(parent));
        return batch;
      },
      {
        batchesCancel: async (id) => {
          asked.push(id);
          return cancelling(id);
        },
      },
    );

    const answer = await translateTheBible(service);

    expect(answer.cancelled).toBe(true);
    expect(answer.results).toHaveLength(2);
    expect(asked).toEqual(["follow-Genesis", "follow-Exodus"]);
    expect(await saved(answer.parentBatchId)).toMatchObject({
      status: "cancelling",
      total_requests: 2,
    });
  });

  it("cancels the book that was starting when someone cancelled it", async () => {
    const asked: string[] = [];
    const service: BatchOperationService = translating(
      async (book, parent) => {
        if (book === "Genesis") await service.cancelBatch(String(parent));
        return writesABook(book, parent);
      },
      {
        batchesCancel: async (id) => {
          asked.push(id);
          return cancelling(id);
        },
      },
    );

    const answer = await translateTheBible(service);

    expect(asked).toEqual(["follow-Genesis"]);
    expect(await statusOf(answer.parentBatchId)).toBe("cancelling");
  });
});

describe("creating the explanations of topics", () => {
  const CATEGORY = "FOLLOW-TEST";

  afterEach(async () => {
    await connection()
      .deleteFrom("topics")
      .where("category", "=", CATEGORY)
      .execute();
  });

  it("is refused before anything is created when a prompt is missing", async () => {
    const { topic_id } = await connection()
      .insertInto("topics")
      .values({ name: "Follow test", category: CATEGORY, slug: "follow-test" })
      .returning("topic_id")
      .executeTakeFirstOrThrow();
    await connection()
      .insertInto("topic_references")
      .values({ topic_id, content: "Genesis 1:1", is_active: true })
      .execute();

    const service = serviceWith({});
    spyOn(
      (service as unknown as { promptRepository: PromptRepository })
        .promptRepository,
      "getActivePromptByType",
    ).mockResolvedValue({ prompt: "Write about topics." } as any);

    await expect(
      service.generateTopicExplanationsBatch(
        MODEL,
        null as unknown as string,
        "en",
        ["no-such-type"],
        "low",
        CATEGORY,
      ),
    ).rejects.toThrow("No prompt is active for topic-no-such-type.");
    const { created } = await connection()
      .selectFrom("batch_jobs")
      .where("model", "=", MODEL)
      .select((eb) => eb.fn.countAll<string>().as("created"))
      .executeTakeFirstOrThrow();
    expect(Number(created)).toBe(0);
  });
});

describe("saving what a finished batch wrote", () => {
  afterEach(async () => {
    await connection()
      .deleteFrom("batch_jobs")
      .where("model", "=", MODEL)
      .execute();
  });

  const finished = async (id: string) =>
    ({
      id,
      status: "completed",
      outputFileId: "file-one",
      requestCounts: { total: 1, completed: 1, failed: 0 },
    }) as any;

  it("is asked for once however many times someone looks at it", async () => {
    await aBatch({ openai_batch_id: "follow-one" });
    const service = serviceWith({ batchesRetrieve: finished });
    const add = spyOn(quietQueue, "add");

    await service.getBatchStatus("follow-one");
    await service.getBatchStatus("follow-one");

    const ids = add.mock.calls.map(([, , options]) => options?.jobId);
    add.mockRestore();
    expect(ids).toEqual(["process-follow-one", "process-follow-one"]);
  });

  it("does nothing the second time", async () => {
    await aBatch({
      openai_batch_id: "follow-one",
      explanations_processed: true,
    });
    const asked: string[] = [];
    const service = serviceWith({
      batchesRetrieve: async (id) => {
        asked.push(id);
        return finished(id);
      },
    });

    await service.processBatch("follow-one", "file-one");

    expect(asked).toEqual([]);
  });
});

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
      batchesCancel: cancelling,
    });

    expect(await service.cancelBatch(String(parent))).toEqual({
      success: true,
      message: "Cancellation process initiated for 2 child batches.",
      stopped: 2,
      refused: 0,
    });
    expect(await statusOf(parent)).toBe("cancelling");
  });

  it("does not say it was cancelled when the provider refused every one", async () => {
    const parent = await aWholeBible("follow-one", "follow-two");
    const service = serviceWith({ batchesCancel: refuses });

    expect(await service.cancelBatch(String(parent))).toEqual({
      success: false,
      message: "None of the child batches could be cancelled.",
      stopped: 0,
      refused: 2,
    });
    expect(await statusOf(parent)).toBe("failed_to_cancel");
  });

  it("tells the ones that refused apart from the ones that stopped", async () => {
    const parent = await aWholeBible("follow-one", "follow-two");
    const service = serviceWith({ batchesCancel: one(refuses, cancelling) });

    expect(await service.cancelBatch(String(parent))).toMatchObject({
      success: true,
      stopped: 1,
      refused: 1,
    });
    expect(await statusOf(parent)).toBe("cancelling");
    expect(await service.getBatchSummary(parent)).toMatchObject({
      aggregate_status: "in_progress",
      status_progress_text: "Partially Cancelled (1/2), 1 still running",
    });
  });

  it("does not count as stopped the ones that were cancelled before", async () => {
    const parent = await aWholeBible("follow-one");
    await aBatch({
      parent_batch_id: parent,
      openai_batch_id: "follow-two",
      status: "cancelled",
    });
    const service = serviceWith({ batchesCancel: refuses });

    expect(await service.cancelBatch(String(parent))).toMatchObject({
      success: false,
      stopped: 0,
      refused: 1,
    });
    expect(await statusOf(parent)).toBe("partially_cancelled");
  });

  it("neither stops nor misses the ones that had just finished", async () => {
    const parent = await aWholeBible("follow-one", "follow-two");
    const service = serviceWith({ batchesCancel: alreadyDone });

    expect(await service.cancelBatch(String(parent))).toMatchObject({
      success: true,
      stopped: 0,
      refused: 0,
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

    expect(await service.monitorBibleBatch(parent)).toMatchObject({
      success: false,
      noAnswer: true,
    });
    expect(await statusOf(parent)).toBe("in_progress");
  });

  it("keeps it cancelled while the rest of its books were never created", async () => {
    const parent = await aBatch({
      batch_type: "bible",
      status: "cancelled",
      total_requests: 66,
    });
    await aBatch({ parent_batch_id: parent, openai_batch_id: "follow-one" });
    const service = serviceWith({
      batchesRetrieve: async (id) =>
        ({
          id,
          status: "in_progress",
          requestCounts: { total: 1, completed: 0, failed: 0 },
        }) as any,
    });

    await service.monitorBibleBatch(parent);

    expect(await statusOf(parent)).toBe("cancelled");
  });

  it("says no part started, instead of asking to try again", async () => {
    const parent = await aBatch({ batch_type: "bible", status: "failed" });

    expect(await serviceWith({}).getBatchSummary(parent)).toMatchObject({
      aggregate_status: "failed",
      status_progress_text: "Failed: no part started",
    });
  });
});
