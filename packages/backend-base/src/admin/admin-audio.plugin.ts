import type ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import { Elysia, t } from "elysia";
import { noTimeLimit } from "../common/no-time-limit";
import { AdminAudioService } from "./services/admin-audio.service";

/**
 * TASK-006: admin audio endpoints. Mounted inside admin.plugin.ts so it
 * inherits the existing auth + adminGuard stack. Routes live under
 * /admin/explanations/audio.
 */

const AdminAudioRowSchema = t.Object({
  audio_id: t.Union([t.String(), t.Null()]),
  explanation_id: t.Number(),
  chapter_id: t.Number(),
  book_id: t.Number(),
  chapter_number: t.Number(),
  explanation_type: t.String(),
  language_code: t.String(),
  audio_language: t.Union([t.String(), t.Null()]),
  voice: t.Union([t.String(), t.Null()]),
  duration_seconds: t.Union([t.Number(), t.Null()]),
  generated_at: t.Union([t.String(), t.Null()]),
  tts_provider: t.Union([t.String(), t.Null()]),
  tts_model: t.Union([t.String(), t.Null()]),
  content_hash: t.Union([t.String(), t.Null()]),
  storage_key: t.Union([t.String(), t.Null()]),
  status: t.Union([
    t.Literal("current"),
    t.Literal("stale"),
    t.Literal("missing"),
    t.Literal("failed"),
  ]),
});

const AdminAudioListResponse = t.Object({
  rows: t.Array(AdminAudioRowSchema),
  total: t.Number(),
});

const BulkRegenBody = t.Object({
  explanationIds: t.Optional(t.Array(t.Number())),
  filters: t.Optional(
    t.Object({
      bookId: t.Optional(t.Number()),
      chapterNumber: t.Optional(t.Number()),
      type: t.Optional(t.String()),
      versionKey: t.Optional(t.String()),
      languageCode: t.Optional(t.String()),
      isStale: t.Optional(t.Boolean()),
    }),
  ),
  voice: t.Optional(t.String()),
  language: t.Optional(t.String()),
});

const adminAudioPlugin = new Elysia().group("/explanations/audio", (app) =>
  app
    .resolve(({ store }: any) => ({
      adminAudioService: new AdminAudioService(store.db),
    }))
    .post(
      "/regenerate",
      async ({ body, adminAudioService }: any) => {
        const result = await adminAudioService.bulkRegenerate({
          explanationIds: body.explanationIds,
          filters: body.filters
            ? {
                ...body.filters,
                type: body.filters.type as ExplanationTypeEnum | undefined,
              }
            : undefined,
          voice: body.voice,
          language: body.language,
        });
        return result;
      },
      {
        beforeHandle: noTimeLimit,
        body: BulkRegenBody,
        response: {
          200: t.Object({
            batch_id: t.String(),
            job_count: t.Number(),
          }),
        },
      },
    )
    .get(
      "/",
      async ({ query, adminAudioService }: any) => {
        return await adminAudioService.listAudios({
          language: query.language,
          voice: query.voice,
          isStale:
            query.isStale === undefined ? undefined : query.isStale === "true",
          chapterId: query.chapterId ? Number(query.chapterId) : undefined,
          type: query.type as ExplanationTypeEnum | undefined,
          versionKey: query.versionKey,
          limit: query.limit ? Number(query.limit) : undefined,
          offset: query.offset ? Number(query.offset) : undefined,
        });
      },
      {
        query: t.Object({
          language: t.Optional(t.String()),
          voice: t.Optional(t.String()),
          isStale: t.Optional(t.String()),
          chapterId: t.Optional(t.String()),
          type: t.Optional(t.String()),
          versionKey: t.Optional(t.String()),
          limit: t.Optional(t.String()),
          offset: t.Optional(t.String()),
        }),
        response: {
          200: AdminAudioListResponse,
        },
      },
    )
    .get(
      "/:audioId",
      async ({ params, adminAudioService }: any) => {
        return await adminAudioService.getAudio(params.audioId);
      },
      {
        params: t.Object({ audioId: t.String() }),
        response: {
          200: AdminAudioRowSchema,
        },
      },
    )
    .delete(
      "/:audioId",
      async ({ params, adminAudioService, set }: any) => {
        await adminAudioService.markStale(params.audioId);
        set.status = 204;
        return undefined;
      },
      {
        params: t.Object({ audioId: t.String() }),
        response: {
          204: t.Void(),
        },
      },
    ),
);

export default adminAudioPlugin;
