import { randomUUID } from "node:crypto";
import type { Queue } from "bullmq";
import type ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import {
  AUDIO_GENERATION_QUEUE,
  type AudioGenerationJobData,
  audioGenerationJobId,
  audioGenerationQueue,
} from "../../bible/audio/audio-generation.queue";
import { AudioRepository } from "../../bible/audio/audio.repository";
import {
  DEFAULT_VOICE_EN,
  isProductVariant,
} from "../../bible/audio/audio.service";
import { NotFoundError, ValidationError } from "../../common/errors";
import type { db } from "../../shared/shared.plugin";

export type AdminAudioStatus = "current" | "stale" | "missing" | "failed";

export interface AdminAudioRow {
  audio_id: string | null;
  explanation_id: number;
  chapter_id: number;
  book_id: number;
  chapter_number: number;
  explanation_type: string;
  language_code: string;
  audio_language: string | null;
  voice: string | null;
  duration_seconds: number | null;
  generated_at: string | null;
  tts_provider: string | null;
  tts_model: string | null;
  content_hash: string | null;
  storage_key: string | null;
  status: AdminAudioStatus;
}

export interface ListAudiosFilters {
  language?: string;
  voice?: string;
  isStale?: boolean;
  chapterId?: number;
  type?: ExplanationTypeEnum;
  versionKey?: string;
  limit?: number;
  offset?: number;
}

export interface BulkRegenerateInput {
  explanationIds?: number[];
  filters?: {
    bookId?: number;
    chapterNumber?: number;
    type?: ExplanationTypeEnum;
    versionKey?: string;
    languageCode?: string;
    isStale?: boolean;
  };
  voice?: string;
  language?: string;
}

const AT_ONCE = 100;

/**
 * TASK-006 admin surface for the audio feature. Lives inside the admin
 * plugin so every endpoint is covered by the existing adminGuard; the
 * service here is pure business logic that can be tested in isolation.
 */
export class AdminAudioService {
  private readonly repository: AudioRepository;

  constructor(
    private readonly db: db,
    private readonly queue: Queue<AudioGenerationJobData> = audioGenerationQueue,
  ) {
    this.repository = new AudioRepository(db);
  }

  async bulkRegenerate(
    input: BulkRegenerateInput,
  ): Promise<{ batch_id: string; job_count: number }> {
    const batch_id = `audio-regen-${randomUUID()}`;
    const jobs = await this.jobsFor(input);

    let queued = 0;
    for (let i = 0; i < jobs.length; i += AT_ONCE) {
      const fresh = await this.withoutTheOnesOnTheirWay(
        jobs.slice(i, i + AT_ONCE),
      );
      await this.queue.addBulk(
        fresh.map((data) => ({
          name: AUDIO_GENERATION_QUEUE,
          data,
          opts: {
            jobId: audioGenerationJobId(data),
            removeOnComplete: { count: 100 },
            removeOnFail: 50,
          },
        })),
      );
      queued += fresh.length;
    }
    return { batch_id, job_count: queued };
  }

  private async withoutTheOnesOnTheirWay(jobs: AudioGenerationJobData[]) {
    const waiting = await Promise.all(
      jobs.map(async (data) => {
        const existing = await this.queue.getJob(audioGenerationJobId(data));
        if (!existing) return false;
        const finished =
          (await existing.isCompleted()) || (await existing.isFailed());
        if (finished) await existing.remove();
        return !finished;
      }),
    );
    return jobs.filter((_, index) => !waiting[index]);
  }

  private async jobsFor({
    explanationIds,
    filters = {},
    voice,
    language,
  }: BulkRegenerateInput) {
    const chosen = explanationIds?.length ? explanationIds : undefined;
    const selected = await this.selection({
      ids: chosen,
      language: filters.languageCode,
      bookId: filters.bookId,
      chapterNumber: filters.chapterNumber,
      type: filters.type,
      isStale: filters.isStale,
    })
      .select([
        "e.explanation_id",
        "e.language_code",
        "e.is_active",
        "a.voice",
        "a.language_code as audio_language",
      ])
      .execute();

    const jobs = new Map<string, AudioGenerationJobData>();
    for (const row of selected) {
      if (!row.is_active)
        throw new ValidationError(
          `Explanation ${row.explanation_id} was replaced by a newer version`,
        );
      const made = row.voice &&
        row.audio_language && {
          voice: row.voice,
          language_code: row.audio_language,
        };
      const variant =
        made && isProductVariant(row.language_code, made)
          ? made
          : { voice: DEFAULT_VOICE_EN, language_code: row.language_code };
      const data: AudioGenerationJobData = {
        explanation_id: row.explanation_id,
        voice: voice ?? variant.voice,
        language_code: language ?? variant.language_code,
      };
      if (!isProductVariant(row.language_code, data))
        throw new ValidationError(
          `Explanation ${row.explanation_id} has no audio in this voice and language`,
        );
      jobs.set(audioGenerationJobId(data), data);
    }
    return [...jobs.values()];
  }

  private selection({
    ids,
    language,
    voice,
    isStale,
    bookId,
    chapterId,
    chapterNumber,
    type,
  }: {
    ids?: number[];
    language?: string;
    voice?: string;
    isStale?: boolean;
    bookId?: number;
    chapterId?: number;
    chapterNumber?: number;
    type?: ExplanationTypeEnum;
  }) {
    let query = this.db
      .getOrCreateConnection()
      .selectFrom("explanations as e")
      .innerJoin("chapters as c", "e.chapter_id", "c.chapter_id")
      .leftJoin(
        "explanation_audios as a",
        "a.explanation_id",
        "e.explanation_id",
      );

    query = ids
      ? query.where("e.explanation_id", "in", [...new Set(ids)])
      : query.where("e.is_active", "=", true);
    if (language) query = query.where("e.language_code", "=", language);
    if (type) query = query.where("e.type", "=", type);
    if (bookId) query = query.where("c.book_id", "=", bookId);
    if (chapterId) query = query.where("c.chapter_id", "=", chapterId);
    if (chapterNumber !== undefined)
      query = query.where("c.chapter_number", "=", chapterNumber);
    if (voice) query = query.where("a.voice", "=", voice);
    if (isStale !== undefined) query = query.where("a.is_stale", "=", isStale);
    return query;
  }

  async listAudios(
    filters: ListAudiosFilters = {},
  ): Promise<{ rows: AdminAudioRow[]; total: number }> {
    const limit = Math.max(1, Math.min(filters.limit ?? 50, 200));
    const offset = Math.max(0, filters.offset ?? 0);

    const query = this.selection(filters);

    const total = Number(
      (
        await query
          .select((eb) => eb.fn.count<number>("e.explanation_id").as("total"))
          .executeTakeFirstOrThrow()
      ).total,
    );

    const rows = await query
      .select([
        "a.audio_id",
        "e.explanation_id",
        "c.chapter_id",
        "c.book_id",
        "c.chapter_number",
        "e.type as explanation_type",
        "e.language_code",
        "a.language_code as audio_language",
        "a.voice",
        "a.duration_seconds",
        "a.generated_at",
        "a.tts_provider",
        "a.tts_model",
        "a.content_hash",
        "a.storage_key",
        "a.is_stale",
      ])
      .orderBy("c.book_id")
      .orderBy("c.chapter_number")
      .orderBy("e.type")
      .orderBy("e.language_code")
      .orderBy("e.explanation_id")
      .orderBy("a.audio_id")
      .limit(limit)
      .offset(offset)
      .execute();

    return {
      rows: rows.map((r) => ({
        audio_id: r.audio_id,
        explanation_id: r.explanation_id,
        chapter_id: r.chapter_id,
        book_id: r.book_id,
        chapter_number: r.chapter_number,
        explanation_type: String(r.explanation_type),
        language_code: r.language_code,
        audio_language: r.audio_language,
        voice: r.voice,
        duration_seconds:
          r.duration_seconds === null ? null : Number(r.duration_seconds),
        generated_at: r.generated_at
          ? new Date(r.generated_at).toISOString()
          : null,
        tts_provider: r.tts_provider,
        tts_model: r.tts_model,
        content_hash: r.content_hash,
        storage_key: r.storage_key,
        status: this.statusOf(r.audio_id, r.is_stale),
      })),
      total,
    };
  }

  async getAudio(audioId: string): Promise<AdminAudioRow> {
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("explanation_audios as a")
      .innerJoin("explanations as e", "e.explanation_id", "a.explanation_id")
      .innerJoin("chapters as c", "e.chapter_id", "c.chapter_id")
      .select([
        "a.audio_id",
        "a.explanation_id",
        "c.chapter_id",
        "c.book_id",
        "c.chapter_number",
        "e.type as explanation_type",
        "e.language_code",
        "a.language_code as audio_language",
        "a.voice",
        "a.duration_seconds",
        "a.generated_at",
        "a.tts_provider",
        "a.tts_model",
        "a.content_hash",
        "a.storage_key",
        "a.is_stale",
      ])
      .where("a.audio_id", "=", audioId)
      .executeTakeFirst();

    if (!row) {
      throw new NotFoundError(`Audio ${audioId} not found`);
    }

    return {
      audio_id: row.audio_id,
      explanation_id: row.explanation_id,
      chapter_id: row.chapter_id,
      book_id: row.book_id,
      chapter_number: row.chapter_number,
      explanation_type: String(row.explanation_type),
      language_code: row.language_code,
      audio_language: row.audio_language,
      voice: row.voice,
      duration_seconds:
        row.duration_seconds === null ? null : Number(row.duration_seconds),
      generated_at: row.generated_at
        ? new Date(row.generated_at).toISOString()
        : null,
      tts_provider: row.tts_provider,
      tts_model: row.tts_model,
      content_hash: row.content_hash,
      storage_key: row.storage_key,
      status: this.statusOf(row.audio_id, row.is_stale),
    };
  }

  /**
   * Soft delete — mark stale. The daily cleanup worker (TASK-004) is the
   * one that actually removes the S3 object and DB row once the stale
   * window passes, so this endpoint stays constant-time.
   */
  async markStale(audioId: string): Promise<void> {
    const row = await this.repository.findById(audioId);
    if (!row) throw new NotFoundError(`Audio ${audioId} not found`);
    await this.db
      .getOrCreateConnection()
      .updateTable("explanation_audios")
      .set({ is_stale: true })
      .where("audio_id", "=", audioId)
      .execute();
  }

  private statusOf(
    audioId: string | null,
    isStale: boolean | null,
  ): AdminAudioStatus {
    if (!audioId) return "missing";
    if (isStale) return "stale";
    return "current";
    // "failed" is reserved for a future state emitted by the worker when
    // the job's failed state is surfaced to the admin table.
  }
}
