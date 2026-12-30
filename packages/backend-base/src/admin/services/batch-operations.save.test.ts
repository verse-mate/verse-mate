import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import type { Queue } from "bullmq";
import { db } from "database";
import type { AiProvider } from "../../shared/ai";
import { BatchOperationService } from "./batch-operations.service";

const MODEL = "save-test-model";
const VERSION = "SAVE-TEST";
const LANGUAGE = "zz-ST";
const FIRST_SAMUEL = 9;

const connection = () => db.getOrCreateConnection();
const quietQueue = { add: async () => ({}) } as unknown as Queue;

const chapterOf = (chapter: number) =>
  connection()
    .selectFrom("chapters")
    .where("book_id", "=", FIRST_SAMUEL)
    .where("chapter_number", "=", chapter)
    .select("chapter_id")
    .executeTakeFirstOrThrow();

const wrote = (custom_id: string, text: string | null) =>
  JSON.stringify({
    custom_id,
    response: {
      status_code: 200,
      body: {
        output_text: text,
        usage: { input_tokens: 100, output_tokens: 50 },
      },
    },
  });

const aBatchThatWrote = async (...lines: string[]) => {
  const { id } = await connection()
    .insertInto("batch_jobs")
    .values({
      batch_type: "book",
      status: "in_progress",
      model: MODEL,
      bible_version: VERSION,
      book_id: FIRST_SAMUEL,
      openai_batch_id: "save-one",
      explanation_types: ["summary"],
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const service = new BatchOperationService(db, quietQueue, quietQueue);
  const asPrivate = service as unknown as {
    _ai: Partial<AiProvider>;
    sourceLanguage: () => Promise<string | undefined>;
  };
  asPrivate._ai = {
    batchesRetrieve: async () =>
      ({
        id: "save-one",
        status: "completed",
        outputFileId: "file-one",
        requestCounts: {
          total: lines.length,
          completed: lines.length,
          failed: 0,
        },
      }) as any,
    filesContent: async () => new Response(lines.join("\n")),
  };
  const source = spyOn(asPrivate, "sourceLanguage").mockResolvedValue(LANGUAGE);
  const translate = spyOn(service, "triggerAutoTranslations").mockResolvedValue(
    [],
  );
  return { id, service, source, translate };
};

const batch = (id: number) =>
  connection()
    .selectFrom("batch_jobs")
    .where("id", "=", id)
    .select(["status", "error_file_content", "total_tokens"])
    .executeTakeFirstOrThrow();

const texts = () =>
  connection()
    .selectFrom("explanations")
    .where("language_code", "=", LANGUAGE)
    .select(["explanation", "version", "is_active"])
    .orderBy("explanation_id")
    .execute();

describe("saving the texts of a book", () => {
  let summaryOf: (chapter: number) => string;

  beforeAll(async () => {
    const ids = [
      (await chapterOf(1)).chapter_id,
      (await chapterOf(2)).chapter_id,
    ];
    summaryOf = (chapter) =>
      `1-samuel-${chapter}-summary-${ids[chapter - 1] ?? 0}`;
    await connection()
      .insertInto("bible_versions")
      .values({
        version_key: VERSION,
        version_name: "Save test",
        language_code: LANGUAGE,
        is_active: false,
      })
      .execute();
  });

  afterEach(async () => {
    await connection()
      .deleteFrom("batch_jobs")
      .where("model", "=", MODEL)
      .execute();
    await connection()
      .deleteFrom("explanations")
      .where("language_code", "=", LANGUAGE)
      .execute();
  });

  afterAll(async () => {
    await connection()
      .deleteFrom("bible_versions")
      .where("version_key", "=", VERSION)
      .execute();
  });

  it("saves them once, and has them translated once, however many times it is asked", async () => {
    const { id, service, translate } = await aBatchThatWrote(
      wrote(summaryOf(1), "Hannah prays."),
    );

    await service.processBatch("save-one", "file-one");
    await service.processBatch("save-one", "file-one");

    expect(await texts()).toEqual([
      { explanation: "Hannah prays.", version: 1, is_active: true },
    ]);
    expect(translate.mock.calls).toEqual([
      [
        [{ bookId: FIRST_SAMUEL, chapterNumber: 1, type: "summary" }],
        MODEL,
        null,
        90000,
        id,
      ],
    ] as any);
    expect(await batch(id)).toMatchObject({
      status: "completed",
      total_tokens: 150,
    });
  });

  it("says which translations did not start, or that none could", async () => {
    const lines = [wrote(summaryOf(1), "Hannah prays.")];
    const some = await aBatchThatWrote(...lines);
    some.translate.mockResolvedValue([
      "Translation to pt: OpenAI refused it (400).",
    ]);
    await some.service.processBatch("save-one", "file-one");
    expect(await batch(some.id)).toMatchObject({
      status: "partial_failure",
      error_file_content: "Translation to pt: OpenAI refused it (400).",
    });

    await connection()
      .deleteFrom("batch_jobs")
      .where("model", "=", MODEL)
      .execute();
    const none = await aBatchThatWrote(...lines);
    none.translate.mockRejectedValue(new Error("connection lost"));
    await none.service.processBatch("save-one", "file-one");
    expect(await batch(none.id)).toMatchObject({
      status: "partial_failure",
      error_file_content: "Its translations did not start.",
    });
  });

  it("does not translate from a language that is itself a translation", async () => {
    const { service, source, translate } = await aBatchThatWrote(
      wrote(summaryOf(1), "Ana ora."),
    );
    source.mockResolvedValue("en-US");

    await service.processBatch("save-one", "file-one");

    expect(await texts()).toHaveLength(1);
    expect(translate).not.toHaveBeenCalled();
  });

  it("names what was not written, and the provider's count does not hide it later", async () => {
    const { id, service } = await aBatchThatWrote(
      wrote(summaryOf(1), "Hannah prays."),
      wrote(summaryOf(2), null),
      wrote(summaryOf(3), "No such chapter."),
    );

    await service.processBatch("save-one", "file-one");
    await service.getBatchStatus("save-one");

    expect(await texts()).toHaveLength(1);
    expect(await batch(id)).toMatchObject({
      status: "partial_failure",
      error_file_content:
        "Chapter 2, summary: nothing was written.\nChapter 3, summary: it could not be saved.",
    });
  });

  it("saves nothing twice when the file did not come the first time", async () => {
    const { service } = await aBatchThatWrote(
      wrote(summaryOf(1), "Hannah prays."),
    );
    const ai = (service as unknown as { _ai: AiProvider })._ai;
    const file = spyOn(ai, "filesContent").mockRejectedValueOnce(
      new Error("timed out"),
    );

    await expect(service.processBatch("save-one", "file-one")).rejects.toThrow(
      "timed out",
    );
    await service.processBatch("save-one", "file-one");

    expect(file).toHaveBeenCalledTimes(2);
    expect(await texts()).toHaveLength(1);
  });
});
