import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { Queue } from "bullmq";
import { db } from "database";
import ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import { APIConnectionError, APIError } from "openai";
import type { PromptRepository } from "../../bible/repository/prompt.repository";
import { ConflictError } from "../../common/errors";
import type { AiProvider } from "../../shared/ai";
import { BatchOperationService } from "./batch-operations.service";
import {
  NOT_SAVED,
  NO_ANSWER_FOR_HOURS,
  NothingToWrite,
  UnconfirmedStart,
} from "./batch-parts";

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

const unknown = async () => {
  throw new APIError(404, undefined, "No such batch", new Headers());
};

const cancelling = async (id: string) => ({ id, status: "cancelling" }) as any;

const answered = (completed: number, failed: number) => async (id: string) =>
  ({
    id,
    status: "completed",
    outputFileId: "file-one",
    requestCounts: { total: completed + failed, completed, failed },
  }) as any;

const statusesIn = async (parent: number) =>
  (
    await connection()
      .selectFrom("batch_jobs")
      .where("parent_batch_id", "=", parent)
      .orderBy("id")
      .select("status")
      .execute()
  ).map(({ status }) => status);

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
      if (book === "Numbers") throw new UnconfirmedStart();
      return writesABook(book, parent);
    });

    const answer = await translateTheBible(service);

    expect(answer.success).toBe(true);
    expect(answer.results[3]).toMatchObject({
      name: "Numbers",
      success: false,
      unconfirmed: true,
    });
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
      total_requests: 62,
      error_file_content:
        "Genesis: No translation prompt is active.\nExodus: It could not be started.\nNumbers: It could not be confirmed that it started. Look for it at OpenAI before you start it again.",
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

describe("sending a batch to the provider", () => {
  const NOBODY = "00000000-0000-4000-8000-000000000000";
  const file = async () => ({ id: "file-one" }) as any;
  const created = async () => ({ id: "follow-sent" }) as any;

  const discovering = async (
    service: BatchOperationService,
    by: string | null = null,
  ) => {
    spyOn(
      (service as unknown as { promptRepository: PromptRepository })
        .promptRepository,
      "getUserPromptByType",
    ).mockResolvedValue({ prompt_template: "Find topics." } as any);
    return service.generateTopicDiscoveryBatch(MODEL, by as string);
  };

  const recorded = () =>
    connection()
      .selectFrom("batch_jobs")
      .where("model", "=", MODEL)
      .select(["openai_batch_id", "status"])
      .execute();

  afterEach(async () => {
    await connection()
      .deleteFrom("batch_jobs")
      .where("model", "=", MODEL)
      .execute();
  });

  it("counts as started a batch that nobody could be told to follow", async () => {
    const add = spyOn(quietQueue, "add").mockImplementation(refuses);
    const service = serviceWith({ filesCreate: file, batchesCreate: created });

    const sent = await discovering(service).finally(() => add.mockRestore());

    expect(sent).toMatchObject([{ id: "follow-sent" }]);
    expect(await recorded()).toEqual([
      { openai_batch_id: "follow-sent", status: "validating" },
    ]);
  });

  it("does not call unstarted a batch the provider may have started", async () => {
    const answers = (error: Error) =>
      serviceWith({
        filesCreate: file,
        batchesCreate: async () => {
          throw error;
        },
      });

    await expect(
      discovering(answers(new APIConnectionError({ message: "timed out" }))),
    ).rejects.toThrow("Look for it at OpenAI before you start it again.");
    await expect(
      discovering(
        answers(new APIError(400, undefined, "No such model", new Headers())),
      ),
    ).rejects.toThrow("OpenAI refused it (400).");
  });

  it("stops at the provider a batch that could not be saved here, or names it", async () => {
    const stopped: string[] = [];
    const stops = serviceWith({
      filesCreate: file,
      batchesCreate: created,
      batchesCancel: async (id) => {
        stopped.push(id);
        return cancelling(id);
      },
    });
    const goesOn = serviceWith({
      filesCreate: file,
      batchesCreate: created,
      batchesCancel: refuses,
    });

    await expect(discovering(stops, NOBODY)).rejects.toThrow("foreign key");
    expect(stopped).toEqual(["follow-sent"]);
    await expect(discovering(goesOn, NOBODY)).rejects.toThrow(
      "It started at OpenAI as follow-sent, but it could not be saved here.",
    );
  });

  it("follows the whole Bible, and not only its books", async () => {
    const add = spyOn(quietQueue, "add");
    const service = serviceWith({});
    spyOn(service, "generateBookBatch").mockImplementation(refuses);

    const { parentBatchId } = await service.generateBibleBatch(
      "NASB1995",
      [ExplanationTypeEnum.summary],
      MODEL,
      null as unknown as string,
    );

    const followed = add.mock.calls.map(([, data]) => data);
    add.mockRestore();
    expect(followed).toEqual([
      { batchId: `parent-${parentBatchId}`, isParent: true },
    ]);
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

  const finished = answered(1, 0);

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

  it("is asked for when the time ran out and part of it had been written", async () => {
    await aBatch({ openai_batch_id: "follow-one" });
    const service = serviceWith({
      batchesRetrieve: async (id) => ({
        ...(await answered(1, 1)(id)),
        status: "expired",
      }),
    });
    const add = spyOn(quietQueue, "add");

    await service.getBatchStatus("follow-one");

    const asked = add.mock.calls.map(([, data]) => data);
    add.mockRestore();
    expect(asked).toEqual([
      { batchId: "follow-one", outputFileId: "file-one" },
    ]);
  });

  it("is not asked for when nobody saved it in its first week", async () => {
    const id = await aBatch({
      openai_batch_id: "follow-one",
      status: "expired",
      created_at: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
    });
    const service = serviceWith({
      batchesRetrieve: async (asked) => ({
        ...(await answered(1, 1)(asked)),
        status: "expired",
      }),
    });
    const add = spyOn(quietQueue, "add");

    await service.getBatchStatus("follow-one");
    await service.monitorAllActiveBatches();

    const asked = add.mock.calls.map(([, { batchId }]) => batchId);
    add.mockRestore();
    expect(asked).not.toContain("follow-one");
    expect(await saved(id)).toMatchObject({
      status: "expired",
      error_file_content: expect.stringContaining("more than a week"),
    });
  });

  it("keeps what is known of a saved batch when the provider forgets it or goes quiet", async () => {
    const id = await aBatch({
      openai_batch_id: "follow-one",
      status: "partial_failure",
      error_file_content: "Chapter 2, summary: nothing was written.",
      explanations_processed: true,
    });
    const before = await saved(id);
    const service = serviceWith({ batchesRetrieve: unknown });

    await service.checkBatch("follow-one");
    await service.giveUpOn("follow-one", "No answer for hours.");

    expect(await saved(id)).toEqual(before as any);
  });

  it("adds why it was given up to what OpenAI had said", async () => {
    const id = await aBatch({
      openai_batch_id: "follow-one",
      error_file_content: "One request failed.",
    });

    await serviceWith({}).giveUpOn("follow-one", "No answer for hours.");

    expect(await saved(id)).toMatchObject({
      status: "failed",
      error_file_content: "One request failed.\nNo answer for hours.",
    });
  });

  it("says once why it could not be saved, however many times it is tried", async () => {
    const id = await aBatch({
      openai_batch_id: "follow-one",
      error_file_content: "One request failed.",
    });
    const service = serviceWith({});

    await service.giveUpOn("follow-one", NO_ANSWER_FOR_HOURS);
    await service.giveUpOn("follow-one", NOT_SAVED);
    await service.giveUpOn("follow-one", NOT_SAVED);

    expect((await saved(id))?.error_file_content).toBe(
      `One request failed.\n${NOT_SAVED}`,
    );
  });

  it("stops asking about a batch the provider no longer knows", async () => {
    const parent = await aWholeBible("follow-one");
    const asked: string[] = [];
    const service = serviceWith({
      batchesRetrieve: async (id) => {
        asked.push(id);
        return unknown();
      },
    });

    await service.monitorBibleBatch(parent);
    await service.monitorBibleBatch(parent);

    expect(asked).toEqual(["follow-one"]);
  });

  it("is not asked about again once it ended with nothing to save", async () => {
    const parent = await aWholeBible("follow-one", "follow-two");
    const asked: string[] = [];
    const service = serviceWith({
      batchesRetrieve: async (id) => {
        asked.push(id);
        return {
          id,
          status: id === "follow-one" ? "cancelled" : "failed",
        } as any;
      },
    });

    await service.monitorBibleBatch(parent);
    await service.monitorBibleBatch(parent);

    expect(asked.sort()).toEqual(["follow-one", "follow-two"]);
    expect(await statusesIn(parent)).toEqual(["cancelled", "failed"]);
  });

  it("no longer asks for it to be followed once it ended with nothing to save", async () => {
    const id = await aBatch({
      openai_batch_id: "follow-one",
      status: "failed",
      error_file_content: NO_ANSWER_FOR_HOURS,
    });

    await serviceWith({
      batchesRetrieve: async () =>
        ({ id: "follow-one", status: "cancelled" }) as any,
    }).checkBatch("follow-one");

    expect(await saved(id)).toMatchObject({
      status: "cancelled",
      error_file_content: null,
    });
  });

  it("is not followed again when it holds others and all of them are saved", async () => {
    const over = await aBatch({
      batch_type: "bible",
      status: "partial_failure",
    });
    const waiting = await aBatch({
      batch_type: "bible",
      status: "partial_failure",
    });
    for (const [parent_batch_id, explanations_processed] of [
      [over, true],
      [waiting, false],
    ] as const)
      await aBatch({
        parent_batch_id,
        status: "partial_failure",
        openai_batch_id: `follow-in-${parent_batch_id}`,
        explanations_processed,
      });
    const add = spyOn(quietQueue, "add");

    await serviceWith({}).monitorAllActiveBatches();

    const asked = add.mock.calls.map(([, { batchId }]) => batchId);
    add.mockRestore();
    expect(asked).toContain(`parent-${waiting}`);
    expect(asked).not.toContain(`parent-${over}`);
  });

  it("is not followed again once it is over and saved", async () => {
    await aBatch({
      openai_batch_id: "follow-one",
      status: "partial_failure",
      explanations_processed: true,
    });
    await aBatch({ openai_batch_id: "follow-two", status: "partial_failure" });
    const add = spyOn(quietQueue, "add");

    await serviceWith({}).monitorAllActiveBatches();

    const asked = add.mock.calls.map(([, { batchId }]) => batchId);
    add.mockRestore();
    expect(asked).toContain("follow-two");
    expect(asked).not.toContain("follow-one");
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
    const service = serviceWith({
      batchesCancel: alreadyDone,
      batchesRetrieve: one(answered(1, 0), answered(0, 1)),
    });

    expect(await service.cancelBatch(String(parent))).toMatchObject({
      success: true,
      stopped: 0,
      refused: 0,
    });
    expect(await statusesIn(parent)).toEqual(["completed", "failed"]);
    expect(await statusOf(parent)).toBe("partial_failure");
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

  it("ends as cancelled when the books that had started are over", async () => {
    const parent = await aBatch({
      batch_type: "bible",
      status: "cancelling",
      total_requests: 66,
    });
    await aBatch({ parent_batch_id: parent, openai_batch_id: "follow-one" });
    const service = serviceWith({ batchesRetrieve: answered(1, 0) });

    await service.monitorBibleBatch(parent);

    expect(await statusOf(parent)).toBe("cancelled");
  });

  it("calls failed a book the provider does not know, and checks the others", async () => {
    const parent = await aWholeBible("follow-one", "follow-two");
    const service = serviceWith({
      batchesRetrieve: one(unknown, answered(1, 0)),
    });

    expect(await service.monitorBibleBatch(parent)).toMatchObject({
      success: true,
      summary: { aggregate_status: "partial_failure" },
    });
    expect(await statusesIn(parent)).toEqual(["failed", "completed"]);
  });

  it("counts a book that was saved in part", async () => {
    const parent = await aBatch({ batch_type: "bible" });
    for (const status of ["completed", "partial_failure"])
      await aBatch({ parent_batch_id: parent, status });

    expect(await serviceWith({}).getBatchSummary(parent)).toMatchObject({
      aggregate_status: "partial_failure",
      status_progress_text: "Partial Failure (1 completed, 1 in part)",
    });
  });

  it("says no part started, instead of asking to try again", async () => {
    const parent = await aBatch({ batch_type: "bible", status: "failed" });

    expect(await serviceWith({}).getBatchSummary(parent)).toMatchObject({
      aggregate_status: "failed",
      status_progress_text: "Failed: no part started",
    });
  });
});
