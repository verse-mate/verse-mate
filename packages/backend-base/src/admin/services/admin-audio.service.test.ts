import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Queue } from "bullmq";
import { db } from "database";
import ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import {
  type AudioGenerationJobData,
  audioGenerationJobId,
} from "../../bible/audio/audio-generation.queue";
import { ValidationError } from "../../common/errors";
import { AdminAudioService } from "./admin-audio.service";

const DEFAULT_VOICE = process.env.TTS_VOICE_EN ?? "alloy";

class FakeQueue {
  public addCalls: Array<{
    data: AudioGenerationJobData;
    jobId: string;
  }> = [];
  public inFlight = new Set<string>();
  public finished = new Map<string, "completed" | "failed">();

  async getJob(jobId: string) {
    const state = this.finished.get(jobId);
    if (!this.inFlight.has(jobId) && !state) return undefined;
    return {
      isCompleted: async () => state === "completed",
      isFailed: async () => state === "failed",
      remove: async () => {
        this.finished.delete(jobId);
        this.inFlight.delete(jobId);
      },
    } as never;
  }

  async addBulk(
    jobs: { data: AudioGenerationJobData; opts: { jobId: string } }[],
  ) {
    for (const { data, opts } of jobs) {
      if (this.inFlight.has(opts.jobId) || this.finished.has(opts.jobId))
        continue;
      this.addCalls.push({ data, jobId: opts.jobId });
      this.inFlight.add(opts.jobId);
    }
    return [] as never;
  }
}

type Explanation = {
  explanation_id: number;
  language_code: string;
  type?: string;
  book_id?: number;
  chapter_number?: number;
  is_active?: boolean;
};

function makeFakeDb(explanations: Explanation[]) {
  function selectFrom() {
    const table = explanations;
    const api: any = {
      _whereClauses: [] as Array<(r: any) => boolean>,
      innerJoin: () => api,
      leftJoin: () => api,
      select: () => api,
      where: (col: string, op: string, val: unknown) => {
        const field = col.replace(/^.*\./, "");
        if (op === "in") {
          const set = new Set(val as unknown[]);
          api._whereClauses.push((r: any) => set.has(r[field]));
        } else {
          api._whereClauses.push((r: any) => r[field] === val);
        }
        return api;
      },
      execute: async () =>
        table.filter((r) => api._whereClauses.every((f: any) => f(r))),
    };
    return api;
  }
  return { getOrCreateConnection: () => ({ selectFrom }) } as never;
}

describe("AdminAudioService.bulkRegenerate", () => {
  let queue: FakeQueue;

  beforeEach(() => {
    queue = new FakeQueue();
  });

  const explanations: Explanation[] = [
    {
      explanation_id: 1,
      language_code: "en",
      book_id: 40,
      chapter_number: 5,
      type: "summary",
      is_active: true,
    },
    {
      explanation_id: 2,
      language_code: "en",
      book_id: 40,
      chapter_number: 5,
      type: "byline",
      is_active: true,
    },
    {
      explanation_id: 3,
      language_code: "en",
      book_id: 40,
      chapter_number: 6,
      type: "byline",
      is_active: true,
    },
    {
      explanation_id: 4,
      language_code: "pt",
      book_id: 41,
      chapter_number: 1,
      type: "summary",
      is_active: true,
    },
  ];

  function makeService() {
    return new AdminAudioService(
      makeFakeDb(explanations),
      queue as unknown as Queue<AudioGenerationJobData>,
    );
  }

  it("with explicit explanationIds: queues one job per id with defaults", async () => {
    const result = await makeService().bulkRegenerate({
      explanationIds: [1, 2],
    });
    expect(result.job_count).toBe(2);
    expect(result.batch_id).toMatch(/^audio-regen-/);
    expect(queue.addCalls).toHaveLength(2);
    expect(queue.addCalls[0].data.explanation_id).toBe(1);
    expect(queue.addCalls[1].data.explanation_id).toBe(2);
  });

  it("with filters bookId=40 + type=byline: resolves to matching ids only", async () => {
    const result = await makeService().bulkRegenerate({
      filters: { bookId: 40, type: "byline" as any },
    });
    expect(result.job_count).toBe(2);
    expect(queue.addCalls.map((c) => c.data.explanation_id).sort()).toEqual([
      2, 3,
    ]);
  });

  it("an explicit regional form of the explanations' language is queued as given", async () => {
    await makeService().bulkRegenerate({
      explanationIds: [1, 2],
      voice: DEFAULT_VOICE,
      language: "en-US",
    });
    expect(queue.addCalls).toHaveLength(2);
    expect(queue.addCalls.every((c) => c.data.voice === DEFAULT_VOICE)).toBe(
      true,
    );
    expect(queue.addCalls.every((c) => c.data.language_code === "en-US")).toBe(
      true,
    );
  });

  it("refuses a voice the product does not offer and queues nothing", async () => {
    await expect(
      makeService().bulkRegenerate({
        explanationIds: [1, 2],
        voice: DEFAULT_VOICE === "nova" ? "alloy" : "nova",
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(queue.addCalls).toHaveLength(0);
  });

  it("refuses a language outside any selected explanation's forms and queues nothing", async () => {
    await expect(
      makeService().bulkRegenerate({
        explanationIds: [1, 4],
        language: "pt",
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(queue.addCalls).toHaveLength(0);
  });

  it("already-in-flight job is not re-enqueued (br-audio-006 dedup)", async () => {
    const targetJobId = audioGenerationJobId({
      explanation_id: 1,
      voice: process.env.TTS_VOICE_EN ?? "alloy",
      language_code: "en",
    });
    queue.inFlight.add(targetJobId);

    const result = await makeService().bulkRegenerate({
      explanationIds: [1, 2],
    });

    expect(result.job_count).toBe(1); // only #2 queued
    expect(queue.addCalls).toHaveLength(1);
    expect(queue.addCalls[0].data.explanation_id).toBe(2);
  });

  it.each(["failed", "completed"] as const)(
    "a %s job for the variant is replaced by a fresh one",
    async (state) => {
      const targetJobId = audioGenerationJobId({
        explanation_id: 1,
        voice: DEFAULT_VOICE,
        language_code: "en",
      });
      queue.finished.set(targetJobId, state);

      const result = await makeService().bulkRegenerate({
        explanationIds: [1],
      });

      expect(result.job_count).toBe(1);
      expect(queue.addCalls.map((c) => c.jobId)).toEqual([targetJobId]);
    },
  );

  it("refuses an explanation version that was replaced, queueing nothing", async () => {
    await expect(
      new AdminAudioService(
        makeFakeDb([
          ...explanations,
          { ...explanations[0], explanation_id: 5, is_active: false },
        ]),
        queue as unknown as Queue<AudioGenerationJobData>,
      ).bulkRegenerate({ explanationIds: [1, 5] }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(queue.addCalls).toHaveLength(0);
  });

  it("empty filter result returns job_count=0 but still returns a batch_id", async () => {
    const result = await makeService().bulkRegenerate({
      filters: { bookId: 99 },
    });
    expect(result.job_count).toBe(0);
    expect(result.batch_id).toMatch(/^audio-regen-/);
    expect(queue.addCalls).toHaveLength(0);
  });

  it("explanationIds dedupes", async () => {
    const result = await makeService().bulkRegenerate({
      explanationIds: [1, 1, 2, 2],
    });
    expect(result.job_count).toBe(2);
  });
});

describe("an explanation with an audio in each form of its language", () => {
  const PHILEMON = 57;
  const LANGUAGE = "pt";
  const TYPE = ExplanationTypeEnum.detailed;
  const connection = () => db.getOrCreateConnection();
  const here = {
    bookId: PHILEMON,
    chapterNumber: 1,
    type: TYPE,
    languageCode: LANGUAGE,
  };
  let queue: FakeQueue;
  let explanationId: number;
  let chapterId: number;

  const madeIn = (
    language_code: string,
    is_stale = false,
    voice = DEFAULT_VOICE,
  ) =>
    connection()
      .insertInto("explanation_audios")
      .values({
        explanation_id: explanationId,
        voice,
        language_code,
        is_stale,
        tts_provider: "stub",
        tts_model: "stub",
        content_hash: "a".repeat(64),
        storage_key: `audio-test-${explanationId}-${language_code}`,
        duration_seconds: 1,
        character_count: 1,
      })
      .execute();

  beforeEach(async () => {
    queue = new FakeQueue();
    const chapter = await connection()
      .selectFrom("chapters")
      .select("chapter_id")
      .where("book_id", "=", PHILEMON)
      .where("chapter_number", "=", 1)
      .executeTakeFirstOrThrow();
    chapterId = chapter.chapter_id;
    const explanation = await connection()
      .insertInto("explanations")
      .values({
        type: TYPE,
        explanation: "audio forms test",
        chapter_id: chapterId,
        version: 1,
        is_active: true,
        language_code: LANGUAGE,
      })
      .returning("explanation_id")
      .executeTakeFirstOrThrow();
    explanationId = explanation.explanation_id;
  });

  afterEach(async () => {
    await connection()
      .deleteFrom("explanations")
      .where("explanation_id", "=", explanationId)
      .execute();
  });

  const service = () =>
    new AdminAudioService(
      db,
      queue as unknown as Queue<AudioGenerationJobData>,
    );

  const mine = async () =>
    (
      await service().listAudios({
        chapterId,
        language: LANGUAGE,
        type: TYPE,
      })
    ).rows.filter(({ explanation_id }) => explanation_id === explanationId);

  const asked = () =>
    queue.addCalls
      .filter(({ data }) => data.explanation_id === explanationId)
      .map(({ data }) => data.language_code)
      .sort();

  it("makes one again in its own language, with today’s voice", async () => {
    await madeIn("pt", false, "a-voice-of-before");

    await service().bulkRegenerate({
      explanationIds: [explanationId],
      language: "pt",
    });

    expect(queue.addCalls.map(({ data }) => data)).toEqual([
      {
        explanation_id: explanationId,
        voice: DEFAULT_VOICE,
        language_code: "pt",
      },
    ]);
  });

  it("shows both, and makes both again", async () => {
    await madeIn("pt");
    await madeIn("pt-BR");

    await service().bulkRegenerate({ filters: here });

    expect(
      (await mine()).map(({ audio_language }) => audio_language).sort(),
    ).toEqual(["pt", "pt-BR"]);
    expect(asked()).toEqual(["pt", "pt-BR"]);
  });

  it("makes only the deleted one again when that is what the list shows", async () => {
    await madeIn("pt");
    await madeIn("pt-BR", true);

    await service().bulkRegenerate({ filters: { ...here, isStale: true } });

    expect(asked()).toEqual(["pt-BR"]);
  });

  it("makes the first one in the language of the text", async () => {
    await service().bulkRegenerate({ filters: here });

    expect((await mine()).map(({ status }) => status)).toEqual(["missing"]);
    expect(asked()).toEqual(["pt"]);
  });
});
