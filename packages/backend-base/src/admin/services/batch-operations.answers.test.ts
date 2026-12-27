import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { Queue } from "bullmq";
import { db } from "database";
import ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import type { AiProvider } from "../../shared/ai";
import { BatchOperationService } from "./batch-operations.service";
import { NOT_SAVED } from "./batch-parts";

const MODEL = "answers-test-model";
const LANGUAGE = "zz-AN";
const VERSION = "ANSWERS";
const FIRST_SAMUEL = 9;
const TOPIC = "Answers Test Topic";

const connection = () => db.getOrCreateConnection();
const quietQueue = { add: async () => ({}) } as unknown as Queue;

const wrote = (custom_id: string, text: string | null) =>
  JSON.stringify({
    custom_id,
    response: {
      status_code: 200,
      body: {
        output: [
          { type: "reasoning", summary: [] },
          { type: "message", content: [{ type: "output_text", text }] },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    },
  });

const save = async (
  batch: { batch_type: string; book_id?: number },
  lines: string[],
  { failedAtOpenai = 0, status = "completed" } = {},
) => {
  const { id } = await connection()
    .insertInto("batch_jobs")
    .values({
      status: "in_progress",
      model: MODEL,
      bible_version: VERSION,
      openai_batch_id: "answers-one",
      explanation_types: [],
      ...batch,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const service = new BatchOperationService(db, quietQueue, quietQueue);
  const ai = {
    batchesRetrieve: async () => ({
      id: "answers-one",
      status,
      outputFileId: "file-one",
      requestCounts: {
        total: lines.length + failedAtOpenai,
        completed: lines.length,
        failed: failedAtOpenai,
      },
    }),
    filesContent: async () => new Response(lines.join("\n")),
  } as unknown as AiProvider;
  (service as unknown as { _ai: AiProvider })._ai = ai;
  const run = () => service.processBatch("answers-one", "file-one");
  const now = () =>
    connection()
      .selectFrom("batch_jobs")
      .where("id", "=", id)
      .select(["status", "explanations_processed", "error_file_content"])
      .executeTakeFirstOrThrow();
  return { ai, service, run, now };
};

const aTopic = async () => {
  const { topic_id } = await connection()
    .insertInto("topics")
    .values({ name: TOPIC, slug: "answers-test-topic", category: "THEME" })
    .returning("topic_id")
    .executeTakeFirstOrThrow();
  return topic_id;
};

const aText = async (language_code = LANGUAGE) => {
  const { chapter_id } = await connection()
    .selectFrom("chapters")
    .where("book_id", "=", FIRST_SAMUEL)
    .where("chapter_number", "=", 1)
    .select("chapter_id")
    .executeTakeFirstOrThrow();
  const { explanation_id } = await connection()
    .insertInto("explanations")
    .values({
      type: ExplanationTypeEnum.summary,
      explanation: "Hannah prayed.",
      chapter_id,
      version: 1,
      is_active: true,
      language_code,
    })
    .returning("explanation_id")
    .executeTakeFirstOrThrow();
  return explanation_id;
};

const texts = () =>
  connection()
    .selectFrom("explanations")
    .where("language_code", "=", LANGUAGE)
    .orderBy("version")
    .select(["explanation", "version", "is_active"])
    .execute();

afterEach(async () => {
  await connection()
    .deleteFrom("batch_jobs")
    .where("model", "=", MODEL)
    .execute();
  await connection()
    .deleteFrom("explanations")
    .where("language_code", "=", LANGUAGE)
    .execute();
  await connection().deleteFrom("topics").where("name", "=", TOPIC).execute();
});

describe("saving the texts of topics", () => {
  const topicTexts = (topicId: string) =>
    connection()
      .selectFrom("topic_explanations")
      .where("topic_id", "=", topicId)
      .orderBy("language_code")
      .select(["language_code", "explanation", "version", "is_active"])
      .execute();

  it("still says a text failed at OpenAI when every text it wrote was saved", async () => {
    const topic = await aTopic();
    const { run, now } = await save(
      { batch_type: "topic-explanations" },
      [wrote(`topic-explanations-${topic}-summary-en-US-1700000000000`, "New")],
      { failedAtOpenai: 1 },
    );

    await run();

    expect(await topicTexts(topic)).toMatchObject([
      { language_code: "en-US", explanation: "New" },
    ]);
    expect(await now()).toMatchObject({
      status: "partial_failure",
      explanations_processed: true,
    });
  });

  it("names the topic whose text did not come", async () => {
    const topic = await aTopic();
    const { run, now } = await save({ batch_type: "topic-explanations" }, [
      wrote(`topic-explanations-${topic}-summary-en-US-1700000000000`, null),
    ]);

    await run();

    expect(await now()).toMatchObject({
      status: "failed",
      error_file_content: `${TOPIC}: nothing was written.`,
    });
  });

  it("replaces the translation a topic already has", async () => {
    const topic = await aTopic();
    const original = await connection()
      .insertInto("topic_explanations")
      .values([
        {
          topic_id: topic,
          type: "summary",
          language_code: "en-US",
          explanation: "New",
        },
        {
          topic_id: topic,
          type: "summary",
          language_code: "pt",
          explanation: "Antiga",
        },
      ])
      .returning("explanation_id")
      .executeTakeFirstOrThrow();
    const { run, now } = await save({ batch_type: "topic-translate" }, [
      wrote(
        `translate-topic|${topic}|summary|pt|${original.explanation_id}`,
        "Nova",
      ),
    ]);

    await run();

    expect(await topicTexts(topic)).toMatchObject([
      { language_code: "en-US", explanation: "New" },
      {
        language_code: "pt",
        explanation: "Nova",
        version: 2,
        is_active: true,
      },
    ]);
    expect(await now()).toMatchObject({ status: "completed" });
  });

  it("keeps the topics it found besides one that already exists", async () => {
    await aTopic();
    const { run, now } = await save({ batch_type: "topic-discovery" }, [
      wrote(
        "topic-discovery-THEME-1700000000000",
        JSON.stringify([
          { name: TOPIC, description: "Again", category: "THEME" },
          { name: TOPIC, description: "Elsewhere", category: "EVENT" },
        ]),
      ),
    ]);

    await run();

    const found = await connection()
      .selectFrom("topics")
      .where("name", "=", TOPIC)
      .orderBy("category")
      .select(["category", "description"])
      .execute();
    expect(found).toEqual([
      { category: "EVENT", description: "Elsewhere" },
      { category: "THEME", description: null },
    ]);
    expect(await now()).toMatchObject({ status: "completed" });
  });
});

describe("saving what was written about topics", () => {
  const second = `${TOPIC} Two`;

  afterEach(async () => {
    await connection()
      .deleteFrom("topics")
      .where("name", "=", second)
      .execute();
  });

  it("keeps the topics it found besides one that cannot be a topic, and names it", async () => {
    const { run, now } = await save({ batch_type: "topic-discovery" }, [
      wrote(
        "topic-discovery-THEME-1700000000000",
        JSON.stringify([
          { name: TOPIC, description: "One", category: "THEME" },
          { name: "Too Long", category: "C".repeat(80) },
          { description: "It has no name.", category: "THEME" },
          { name: second, description: "Two", category: "THEME" },
        ]),
      ),
    ]);

    await run();

    const found = await connection()
      .selectFrom("topics")
      .where("name", "in", [TOPIC, second, "Too Long"])
      .orderBy("name")
      .select("name")
      .execute();
    expect(found).toEqual([{ name: TOPIC }, { name: second }]);
    expect(await now()).toMatchObject({
      status: "partial_failure",
      error_file_content:
        "Too Long: it could not be saved.\nA topic: it has no name.",
    });
  });

  it("puts new references in the place of the ones in use, and keeps those", async () => {
    const topic_id = await aTopic();
    await connection()
      .insertInto("topic_references")
      .values({ topic_id, content: "Luke 2", version: 3, is_active: true })
      .execute();
    const { run, now } = await save({ batch_type: "topic-references" }, [
      wrote(`topic-references-${topic_id}-1700000000000`, "Luke 2; John 1"),
    ]);

    await run();

    const references = await connection()
      .selectFrom("topic_references")
      .where("topic_id", "=", topic_id)
      .orderBy("version")
      .select(["content", "version", "is_active"])
      .execute();
    expect(references).toEqual([
      { content: "Luke 2", version: 3, is_active: false },
      { content: "Luke 2; John 1", version: 4, is_active: true },
    ]);
    expect(await now()).toMatchObject({ status: "completed" });
  });

  it("reads a translated name in each way it comes", async () => {
    const topic_id = await aTopic();
    const ways = {
      z1: '{"name": "Medo", "description": "O que assusta."}',
      z2: "Name: Medo\nDescription: O que assusta.",
      z3: "Medo\nO que assusta.",
    };
    const { run, now } = await save(
      { batch_type: "topic-translate-names" },
      Object.entries(ways).map(([language, text]) =>
        wrote(`topic-translate-name|${topic_id}|${language}`, text),
      ),
    );

    await run();

    const names = await connection()
      .selectFrom("topic_translations")
      .where("topic_id", "=", topic_id)
      .orderBy("language_code")
      .select(["language_code", "translated_name", "translated_description"])
      .execute();
    expect(names).toEqual(
      Object.keys(ways).map((language_code) => ({
        language_code,
        translated_name: "Medo",
        translated_description: "O que assusta.",
      })),
    );
    expect(await now()).toMatchObject({ status: "completed" });
  });
});

describe("saving rephrased and translated texts", () => {
  it("forgets that it could not be saved once it is", async () => {
    const { run, now } = await save({ batch_type: "translate" }, [
      wrote(`translate|1 Samuel|1|summary|${LANGUAGE}|7`, "Ana orou."),
    ]);
    await connection()
      .updateTable("batch_jobs")
      .set({ error_file_content: NOT_SAVED })
      .where("model", "=", MODEL)
      .execute();

    await run();

    expect(await now()).toMatchObject({
      status: "completed",
      error_file_content: null,
    });
  });

  it("saves a rephrased text over the one it was made from, whatever the book is called", async () => {
    const original = await aText();
    const { run, now } = await save({ batch_type: "rephrase" }, [
      wrote(
        `rephrase|1-samuel|1|summary|${VERSION}|${original}`,
        "Hannah asked.",
      ),
    ]);

    await run();

    expect(await texts()).toEqual([
      { explanation: "Hannah prayed.", version: 1, is_active: false },
      { explanation: "Hannah asked.", version: 2, is_active: true },
    ]);
    expect(await now()).toMatchObject({ status: "completed" });
  });

  it("does not call finished a batch it saved nothing from", async () => {
    const { run, now } = await save({ batch_type: "rephrase" }, [
      wrote(`rephrase|1-samuel|1|summary|${VERSION}|0`, "Hannah asked."),
    ]);

    await run();

    expect(await now()).toMatchObject({
      status: "failed",
      error_file_content:
        "1-samuel 1, summary: the text it was made from is gone.",
    });
  });

  it("names the translations that did not come, or came without a part", async () => {
    const { run, now } = await save({ batch_type: "translate" }, [
      wrote(`translate|1 Samuel|1|summary|${LANGUAGE}|7`, "Ana orou."),
      wrote(`translate|1 Samuel|2|summary|${LANGUAGE}|8`, null),
      wrote(`translate|1 Samuel|3|byline|${LANGUAGE}|9|chunk|0|of|2`, "Um."),
    ]);

    await run();

    expect(await texts()).toMatchObject([{ explanation: "Ana orou." }]);
    expect(await now()).toMatchObject({
      status: "partial_failure",
      error_file_content:
        "1 Samuel 2, summary: nothing was written.\n1 Samuel 3, byline: only 1 of 2 parts were written.",
    });
  });

  it("puts a translation back together from its parts", async () => {
    const { run } = await save({ batch_type: "auto-translate" }, [
      wrote(`translate|1 Samuel|1|byline|${LANGUAGE}|9|chunk|1|of|2`, "Dois."),
      wrote(`translate|1 Samuel|1|byline|${LANGUAGE}|9|chunk|0|of|2`, "Um."),
    ]);

    await run();

    const [{ explanation }] = await texts();
    expect(explanation.indexOf("Um.")).toBeLessThan(
      explanation.indexOf("Dois."),
    );
  });

  it("names the study that did not come in the right shape", async () => {
    const { run, now } = await save({ batch_type: "translate-study" }, [
      wrote(`study|1 Samuel|4|${LANGUAGE}|1`, "not a study"),
    ]);

    await run();

    expect(await now()).toMatchObject({
      status: "failed",
      error_file_content:
        "1 Samuel 4: what was written is not a study that can be shown.",
    });
  });
});

describe("saving the highlights of a book", () => {
  const PHILEMON = 57;
  const highlights = () =>
    connection()
      .selectFrom("auto_highlights")
      .where("book_id", "=", PHILEMON)
      .select(["chapter_number", "start_verse"])
      .execute();
  const answer = (text: string | null) =>
    wrote("auto-highlight-57-Philemon-1700000000000", text);
  const batch = { batch_type: "auto-highlight", book_id: PHILEMON };
  let theme: { theme_id: number; name: string };

  const alreadyMarked = async () => {
    theme = await connection()
      .selectFrom("highlight_themes")
      .where("is_active", "=", true)
      .select(["theme_id", "name"])
      .executeTakeFirstOrThrow();
    await connection()
      .insertInto("auto_highlights")
      .values({
        theme_id: theme.theme_id,
        book_id: PHILEMON,
        chapter_number: 1,
        start_verse: 3,
        end_verse: 3,
        relevance_score: 1,
      })
      .execute();
  };

  afterEach(async () => {
    await connection()
      .deleteFrom("auto_highlights")
      .where("book_id", "=", PHILEMON)
      .execute();
  });

  it("replaces the ones it had", async () => {
    await alreadyMarked();
    const { run, now } = await save(batch, [
      answer(`{verse:Philemon 1:6} - ${theme.name} - Relevance: 2`),
    ]);

    await run();

    expect(await highlights()).toEqual([{ chapter_number: 1, start_verse: 6 }]);
    expect(await now()).toMatchObject({ status: "completed" });
  });

  it("keeps the ones it had when the answer marks nothing", async () => {
    await alreadyMarked();
    const { run, now } = await save(batch, [answer("I cannot help with that")]);

    await run();

    expect(await highlights()).toEqual([{ chapter_number: 1, start_verse: 3 }]);
    expect(await now()).toMatchObject({
      status: "failed",
      error_file_content: "Philemon: it marks no verse of this book.",
    });
  });

  it("is tried again when the answer cannot be fetched", async () => {
    await alreadyMarked();
    const { ai, run, now } = await save(batch, [
      answer(`{verse:Philemon 1:6} - ${theme.name} - Relevance: 2`),
    ]);
    spyOn(ai, "filesContent").mockRejectedValueOnce(new Error("timed out"));

    await expect(run()).rejects.toThrow("timed out");
    expect(await highlights()).toEqual([{ chapter_number: 1, start_verse: 3 }]);
    expect(await now()).toMatchObject({ explanations_processed: false });

    await run();
    expect(await highlights()).toEqual([{ chapter_number: 1, start_verse: 6 }]);
  });
});
