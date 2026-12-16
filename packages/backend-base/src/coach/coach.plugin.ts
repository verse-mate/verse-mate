import { Elysia, status, t } from "elysia";
import { authDerive, requireSession } from "../auth/auth.utils";
import { clientBucket } from "../common/client-ip";
import { isEmailAddress } from "../common/email-address";
import { createErrorHandler } from "../common/error-handler";
import {
  type ApiError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "../common/errors";
import { isoDate, isoDateOrNull } from "../common/iso-date";
import { createRateLimit } from "../common/rate-limit.middleware";
import {
  ConflictResponse,
  DateTime,
  DateTimeOrNull,
  ForbiddenResponse,
  NotFoundResponse,
  StandardErrorResponses,
  UnauthorizedResponse,
} from "../common/response-schemas";
import { getAiProvider } from "../shared/ai";
import shared from "../shared/shared.plugin";
import { MAX_RECORDING_BYTES } from "./coach-class-recordings.service";
import { CoachHostImportService } from "./coach-host-import.service";
import { CoachIdentityService } from "./coach-identity.service";
import coachLearningPlugin from "./coach-learning.plugin";
import { CoachMonthlyService } from "./coach-monthly.service";
import {
  NOTETAKER_CONNECT_URL,
  isTimeZone,
  notetakerTokenOk,
} from "./coach-notetaker";
import { MINTED_URL_LIFETIME_SECONDS } from "./coach-retained-media.service";
import { HOLD_KINDS } from "./coach-session-state";
import {
  AddressChangeDescriptionSchema,
  AdminCoachClassSchema,
  AmendmentBodySchema,
  BigIdeasReviewRowSchema,
  COACH_REFUSALS,
  CoachClassSchema,
  type CoachRefusal,
  type CoachRefusalRoute,
  CoverageReportSchema,
  EMAIL_RULE,
  IdentityAuditSchema,
  ImprovementsEditBodySchema,
  LeaderMonthlyResponseSchema,
  LikelyDuplicateSchema,
  MonthlyReportEditSchema,
  MonthlyReportRowSchema,
  MonthlySchema,
  NoteSchema,
  NotetakerActivitySchema,
  NotetakerComparisonSchema,
  NotetakerDisconnectSchema,
  NotetakerMeetingsSchema,
  NotetakerStatusSchema,
  NotetakerZoomSchema,
  ParallelRunComparisonSchema,
  PublicClassPageSchema,
  ReportSchema,
  ReportSummaryItemSchema,
  ReviewStateSchema,
  RevisionResultSchema,
  RevisionSendSchema,
  RevisionsSchema,
  RotatingClassBodySchema,
  RotatingClassSchema,
  RubricContractSchema,
  UploadClassSchema,
  UploadPartsSchema,
  UploadRequestBodySchema,
  UploadViewSchema,
} from "./coach.schema";
import {
  CoachService,
  PIPELINE_FAILURES_MAX,
  PIPELINE_FAILURES_PAGE,
} from "./coach.service";
import {
  AddLeaderDto,
  AddNoteDto,
  AdminCoachClassDto,
  type ClassRecurrence,
  CoachClassDto,
  UpdateAffiliatedChurchDto,
  UpdateBibleCoachDto,
  UpdateRecordingLinkDto,
  UpdateZoomLinkDto,
} from "./dto/coach.dto";
import type { CoachClassInput } from "./repository/coach.repository";
import { rubricContract } from "./rubric";

const caller = (context: {
  currentUserId?: string | null;
  request: Request;
  server?: { requestIP(request: Request): { address: string } | null } | null;
}) =>
  context.currentUserId ??
  `ip:${clientBucket(context.request, context.server)}`;

export const requireNotetaker = ({
  headers,
}: {
  headers: Record<string, string | undefined>;
}) => {
  if (!notetakerTokenOk(headers.authorization))
    throw status(
      401,
      new UnauthorizedError("Authentication required").toResponse(),
    );
};

const coachRateLimit = createRateLimit({
  windowSeconds: 60,
  max: 120,
  keyGenerator: (context) => `coach:${caller(context)}`,
  message: "Too many coaching requests, please try again in a minute",
});

// A class recordings page is opened without signing in: per address (D33).
const classPageRateLimit = createRateLimit({
  windowSeconds: 60,
  max: 60,
  keyGenerator: (context) => `class-page:${caller(context)}`,
  message: "Too many requests, please try again in a minute",
});

const mintRateLimit = createRateLimit({
  windowSeconds: 60,
  max: 20,
  keyGenerator: (context) => `coach-mint:${caller(context)}`,
  message: "Too many recording requests, please try again in a minute",
});

/** Empty (clear) or a well-formed http(s) URL, shared by zoom + recording. */
const isBlankOrHttpUrl = (v: string): boolean =>
  v === "" || /^https?:\/\/\S+$/i.test(v);

export { EMAIL_RULE };

const REFUSAL_ERRORS = {
  400: ValidationError,
  403: ForbiddenError,
  404: NotFoundError,
  409: ConflictError,
} as const;

function refuse<R extends CoachRefusalRoute>(
  route: R,
  code: string,
  extra: { message?: string; details?: Record<string, unknown> } = {},
): ApiError {
  const listed = (COACH_REFUSALS[route] as Record<string, CoachRefusal>)[code];
  const details = { refusal: code, ...extra.details };
  if (!listed) return new ValidationError(`Refused: ${code}`, details);
  return new REFUSAL_ERRORS[listed.status](
    extra.message ?? listed.message,
    details,
  );
}

const supersededMessage = (copyOfRecord: string) =>
  `Refused: this copy is superseded by ${copyOfRecord}, the class meeting's copy of record. Only that copy is released, requeued, redelivered or re-shared`;

function revisionResponse<
  T extends {
    applied: boolean;
    refusal?: string;
    violations?: Array<{ rule: string; detail: string }>;
    status?: { label: string };
  },
>(route: CoachRefusalRoute, result: T) {
  if (result.refusal && result.refusal in COACH_REFUSALS[route])
    throw refuse(route, result.refusal);
  return {
    ...result,
    violations: result.violations?.map((v) => `${v.rule}: ${v.detail}`),
    status: result.status?.label,
  };
}

// ─── Response schemas ──────────────────────────────────────────────────────
// ReportSchema (and its parts) live in coach.schema.ts, a side-effect-free
// module so the response contract can be unit-tested without booting the
// plugin. Elysia strips any response field not declared in that schema, which
// is why the coaching prose must be present there to reach the portal.

const MonthsAnswerSchema = t.Object({
  added: t.Array(t.String()),
  changed: t.Array(t.String()),
  unchanged: t.Array(t.String()),
});

const HostImportAnswerSchema = t.Object({
  leader: t.Union([t.String(), t.Null()]),
  refusal: t.Union([t.String(), t.Null()]),
  added: t.Array(t.String()),
  changed: t.Array(t.String()),
  unchanged: t.Array(t.String()),
  notWritten: t.Array(t.Object({ id: t.String(), reason: t.String() })),
  storeOnly: t.Array(t.String()),
  months: MonthsAnswerSchema,
  version: t.Union([t.String(), t.Null()]),
  reportCount: t.Union([t.Number(), t.Null()]),
});

const MeSchema = t.Object({
  isCoach: t.Boolean(),
  isAdmin: t.Boolean(),
  profile: t.Union([
    t.Object({
      id: t.String(),
      name: t.String(),
      email: t.String(),
      group: t.String(),
      coachName: t.String(),
    }),
    t.Null(),
  ]),
  zoomLink: t.String(),
  affiliatedChurch: t.String(),
  bibleCoach: t.String(),
  model: t.String(),
  clusters: t.Array(t.Object({ name: t.String(), weight: t.Number() })),
  statusBands: t.Array(
    t.Object({ min: t.Number(), label: t.String(), emoji: t.String() }),
  ),
});

// Shared validation + normalization for a class body. Mirrors the zoom-link
// route's URL rule, enforces an ISO yyyy-mm-dd (or empty) date, a 24-hour
// HH:MM (or empty) start time and a known IANA zone whenever a time is set.
// Returns the CoachClassInput the service/repository expect (empty → null).
function normalizeClassBody(body: {
  name: string;
  classDate: string;
  recurrence: ClassRecurrence;
  zoomLink: string;
  startTime?: string;
  timeZone?: string;
  notetaker?: boolean;
}): CoachClassInput {
  const name = body.name.trim();
  if (!name) throw new ValidationError("Class name is required");

  const zoomLink = body.zoomLink.trim();
  if (zoomLink && !/^https?:\/\/\S+$/i.test(zoomLink)) {
    throw new ValidationError("Enter a valid http(s) link");
  }

  const classDate = body.classDate.trim();
  if (classDate && !/^\d{4}-\d{2}-\d{2}$/.test(classDate)) {
    throw new ValidationError("Date must be in YYYY-MM-DD format");
  }

  const startTime = (body.startTime ?? "").trim();
  if (startTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
    throw new ValidationError("Start time must be in HH:MM (24-hour) format");
  }
  const timeZone = (body.timeZone ?? "").trim();
  if (timeZone && !isTimeZone(timeZone)) {
    throw new ValidationError("Choose a time zone from the list");
  }
  if (startTime && !timeZone) {
    throw new ValidationError("Choose the time zone the start time is in");
  }

  return {
    name,
    classDate: classDate || null,
    recurrence: body.recurrence,
    zoomLink,
    startTime: startTime || null,
    timeZone: timeZone || null,
    notetaker: body.notetaker ?? true,
  };
}

const SummaryPageSchema = t.Object({
  items: t.Array(ReportSummaryItemSchema),
  total: t.Number(),
  streakWeeks: t.Number(),
  quarterSessions: t.Number(),
});

const PageQuery = t.Object({
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
  offset: t.Optional(t.Numeric({ minimum: 0 })),
});

const CoachSummarySchema = t.Object({
  id: t.String(),
  name: t.String(),
  group: t.String(),
  coachName: t.String(),
  sessionCount: t.Number(),
  addressChange: t.Optional(
    t.Union([
      t.Object({
        newEmail: t.String(),
        state: t.Union([
          t.Literal("pending"),
          t.Literal("expired"),
          t.Literal("refused"),
        ]),
        reason: t.Union([t.String(), t.Null()]),
        requestedAt: t.String(),
        expiresAt: t.String(),
      }),
      t.Null(),
    ]),
  ),
  latest: t.Union([
    t.Object({
      date: t.String(),
      dateLabel: t.String(),
      score: t.Number(),
      status: t.String(),
      statusEmoji: t.String(),
    }),
    t.Null(),
  ]),
});

const TrendRowSchema = t.Object(
  { date: t.String(), dateLabel: t.String() },
  { additionalProperties: t.Union([t.Number(), t.Null()]) },
);

const TrendsSchema = t.Object({
  scoreSeries: t.Array(
    t.Object({
      date: t.String(),
      dateLabel: t.String(),
      session: t.String(),
      score: t.Number(),
      status: t.String(),
      reportId: t.String(),
    }),
  ),
  clusterSeries: t.Array(TrendRowSchema),
  dimensionSeries: t.Array(TrendRowSchema),
  delta: t.Union([
    t.Object({
      score: t.Number(),
      from: t.Number(),
      to: t.Number(),
      fromLabel: t.String(),
      toLabel: t.String(),
    }),
    t.Null(),
  ]),
});

// ─── Plugin ────────────────────────────────────────────────────────────────
//
// Auth: every route derives `currentUserId` from the bearer token. A missing
// / invalid token → 401 (UnauthorizedError). A valid token whose account is
// not in the coaching roster → 403 (ForbiddenError), the web client renders
// its "not a coaching account" gate on 403 and its "sign in" gate on 401.

const plugin = new Elysia()
  .use(shared)
  .onError(createErrorHandler("coach plugin"))
  .state((state) => ({
    ...state,
    coachService: new CoachService(state.db, state.notification),
  }))
  .use(coachLearningPlugin)
  .group("/coach", (app) =>
    app
      // ── The rubric contract ───────────────────────────────────────────
      // The ONE definition of clusters, weights, the dimension mapping, each
      // dimension's explainer and target, and both band scales. Declared
      // BEFORE the session-derived routes because it carries no leader data:
      // it is the scoring model itself, and the portal needs it to render an
      // explainer for a score it is already showing. Serving it is what lets
      // verse-mate-web delete its hand-maintained copies (task 8.2).
      .get("/rubric", () => rubricContract(), {
        response: {
          200: RubricContractSchema,
          ...StandardErrorResponses,
        },
      })
      // ── The notetaker's feed ──────────────────────────────────────────
      // Every class the notetaker records, read by the notetaker itself
      // (coach-notetaker.ts) with its own bearer token, not a user session:
      // declared before authDerive for that reason.
      .get(
        "/notetaker/classes",
        async ({ headers, store: { coachService } }) => {
          if (!notetakerTokenOk(headers.authorization))
            throw new UnauthorizedError("Authentication required");
          return { classes: await coachService.notetakerClasses() };
        },
        {
          response: {
            200: t.Object({ classes: t.Array(AdminCoachClassSchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
          },
        },
      )
      // ── Class recordings (ThorSPB/notetaker D33) ──────────────────────
      // After a class the notetaker registers its video, uploads it straight
      // to object storage through the address it gets back, then confirms;
      // its retention deletes it 90 days later. Its own bearer token.
      .post(
        "/notetaker/recordings",
        async ({ headers, body, store: { coachService } }) => {
          if (!notetakerTokenOk(headers.authorization))
            throw new UnauthorizedError("Authentication required");
          if (
            !Number.isInteger(body.sizeBytes) ||
            body.sizeBytes <= 0 ||
            body.sizeBytes > MAX_RECORDING_BYTES
          )
            throw new ValidationError("sizeBytes is out of range");
          const registered = await coachService.classRecordings().register({
            classId: body.classId,
            startedAt: body.startedAt,
            durationS: body.durationS ?? null,
            sizeBytes: body.sizeBytes,
          });
          if (!registered) throw new NotFoundError("Class not found");
          return registered;
        },
        {
          transform: requireNotetaker,
          body: t.Object({
            classId: t.String({ maxLength: 64 }),
            startedAt: t.String({ maxLength: 40 }),
            durationS: t.Optional(t.Union([t.Integer(), t.Null()])),
            sizeBytes: t.Number(),
          }),
          response: {
            200: t.Object({
              recordingId: t.String(),
              uploadUrl: t.String(),
              expiresAt: t.String(),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...NotFoundResponse,
          },
        },
      )
      .post(
        "/notetaker/recordings/:id/complete",
        async ({ headers, params, store: { coachService } }) => {
          if (!notetakerTokenOk(headers.authorization))
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.classRecordings().complete(params.id)))
            throw new NotFoundError("Recording not found");
          return { success: true };
        },
        {
          params: t.Object({ id: t.String() }),
          response: {
            200: t.Object({ success: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...NotFoundResponse,
          },
        },
      )
      .delete(
        "/notetaker/recordings/:id",
        async ({ headers, params, store: { coachService } }) => {
          if (!notetakerTokenOk(headers.authorization))
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.classRecordings().remove(params.id)))
            throw new NotFoundError("Recording not found");
          return { success: true };
        },
        {
          params: t.Object({ id: t.String() }),
          response: {
            200: t.Object({ success: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...NotFoundResponse,
          },
        },
      )
      // A class's recordings page: anyone with its link, no sign-in. The
      // token is the only key; an unknown, turned-off or replaced one is 404.
      .get(
        "/public/classes/:token",
        async ({ params, store: { coachService } }) => {
          const page = await coachService
            .classRecordings()
            .publicPage(params.token);
          if (!page) throw new NotFoundError("Class not found");
          return page;
        },
        {
          beforeHandle: classPageRateLimit,
          params: t.Object({ token: t.String({ maxLength: 64 }) }),
          response: {
            200: PublicClassPageSchema,
            ...StandardErrorResponses,
            ...NotFoundResponse,
          },
        },
      )
      .get(
        "/public/classes/:token/recordings/:id",
        async ({ params, store: { coachService } }) => {
          const watch = await coachService
            .classRecordings()
            .watchUrl(params.token, params.id);
          if (!watch) throw new NotFoundError("Recording not found");
          return watch;
        },
        {
          beforeHandle: classPageRateLimit,
          params: t.Object({
            token: t.String({ maxLength: 64 }),
            id: t.String({ maxLength: 64 }),
          }),
          response: {
            200: t.Object({ url: t.String(), expiresAt: t.String() }),
            ...StandardErrorResponses,
            ...NotFoundResponse,
          },
        },
      )
      .derive({ as: "scoped" }, authDerive)
      .onBeforeHandle(coachRateLimit)
      .post(
        "/confirm-address/describe",
        async ({ body, store: { coachService } }) => {
          const change = await coachService.describeLeaderEmailChange(
            body.token,
          );
          if (!change)
            throw refuse(
              "POST /coach/confirm-address/describe",
              "invalid-link",
            );
          return change;
        },
        {
          body: t.Object({ token: t.String({ maxLength: 200 }) }),
          response: {
            200: AddressChangeDescriptionSchema,
            ...StandardErrorResponses,
            ...NotFoundResponse,
          },
        },
      )
      .post(
        "/confirm-address",
        async ({ body, store: { coachService } }) => {
          const result = await coachService.confirmLeaderEmailChange(
            body.token,
          );
          if (result.ok)
            return { email: result.email, noticeSent: result.noticeSent };
          throw refuse("POST /coach/confirm-address", result.refusal);
        },
        {
          body: t.Object({ token: t.String({ maxLength: 200 }) }),
          response: {
            200: t.Object({ email: t.String(), noticeSent: t.Boolean() }),
            ...StandardErrorResponses,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .get(
        "/me",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const me = await coachService.getMe(currentUserId);
          if (me) return me;
          if (await coachService.needsEmailConfirmation(currentUserId))
            throw refuse("GET /coach/me", "confirm-email");
          throw new ForbiddenError("Not a coaching account");
        },
        {
          response: {
            200: MeSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .get(
        "/reports",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const reports = await coachService.getReports(currentUserId);
          if (!reports) throw new ForbiddenError("Not a coaching account");
          return { reports };
        },
        {
          response: {
            200: t.Object({ reports: t.Array(ReportSchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // ── Paginated session list (new shape) ────────────────────────────
      // Added ALONGSIDE /reports so the portal can migrate without a
      // breaking change; /reports is retired once web is on this route.
      .get(
        "/reports/summary",
        async ({ store: { coachService }, currentUserId, query }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const me = await coachService.getMe(currentUserId);
          if (!me?.profile) throw new ForbiddenError("Not a coaching account");
          return coachService.getReportSummaries(me.profile.id, {
            limit: query.limit,
            offset: query.offset,
          });
        },
        {
          // Validated at the boundary: a non-numeric page input is a CLIENT
          // error. Parsed as strings and coerced with Number() it reached SQL
          // as NaN and returned a 500 quoting Postgres.
          transform: requireSession(),
          query: t.Object({
            limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
            offset: t.Optional(t.Numeric({ minimum: 0 })),
          }),
          response: {
            200: SummaryPageSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // ── One session's full content ────────────────────────────────────
      // Resolves an immutable OR legacy id; an unknown id is an explicit
      // 404 rather than silently rendering a different session.
      .get(
        "/reports/:reportId",
        async ({ store: { coachService }, currentUserId, params }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const me = await coachService.getMe(currentUserId);
          if (!me?.profile) throw new ForbiddenError("Not a coaching account");
          // SECURITY: scope to the caller's own coaching record.
          const report = await coachService.getReportDetail(
            me.profile.id,
            params.reportId,
          );
          if (!report) throw new NotFoundError("Session not found");
          return { report };
        },
        {
          response: {
            200: t.Object({ report: ReportSchema }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      // ── One session's retained recording ──────────────────────────────
      // A separate call on purpose (design D10, task 4.5). The address is
      // minted for ONE session at a time and lives one hour, so a paginated
      // list mints nothing; the detail response says only WHETHER material
      // exists. A browser media element cannot send a bearer header, so the
      // API never proxies the bytes, object storage serves them, Range
      // requests included.
      .get(
        "/reports/:reportId/recording-url",
        async ({ store: { coachService }, currentUserId, params }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const me = await coachService.getMe(currentUserId);
          if (!me) throw new ForbiddenError("Not a coaching account");
          const url = await coachService.mintRetainedUrl({
            reportId: params.reportId,
            requesterCoachId: me.profile?.id ?? null,
            isAdmin: me.isAdmin,
            kind: "recording",
          });
          // One answer for every refusal, not this leader's session, no
          // session, no retained asset. A 'you may not' that reads differently
          // from a 'there is nothing' tells an unrelated leader which sessions
          // exist.
          if (!url) throw new NotFoundError("No retained recording");
          return { url, expiresInSeconds: MINTED_URL_LIFETIME_SECONDS };
        },
        {
          beforeHandle: mintRateLimit,
          response: {
            200: t.Object({
              url: t.String(),
              expiresInSeconds: t.Number(),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .get(
        "/reports/:reportId/transcript-url",
        async ({ store: { coachService }, currentUserId, params }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const me = await coachService.getMe(currentUserId);
          if (!me) throw new ForbiddenError("Not a coaching account");
          const url = await coachService.mintRetainedUrl({
            reportId: params.reportId,
            requesterCoachId: me.profile?.id ?? null,
            isAdmin: me.isAdmin,
            kind: "transcript",
          });
          if (!url) throw new NotFoundError("No retained transcript");
          return { url, expiresInSeconds: MINTED_URL_LIFETIME_SECONDS };
        },
        {
          beforeHandle: mintRateLimit,
          response: {
            200: t.Object({
              url: t.String(),
              expiresInSeconds: t.Number(),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .get(
        "/uploads/classes",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const coachId = await coachService.leaderIdFor(currentUserId);
          if (!coachId) throw new ForbiddenError("Not a coaching account");
          return {
            classes: (await coachService.uploads().classesFor(coachId)) ?? [],
          };
        },
        {
          response: {
            200: t.Object({ classes: t.Array(UploadClassSchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .get(
        "/uploads",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const coachId = await coachService.leaderIdFor(currentUserId);
          if (!coachId) throw new ForbiddenError("Not a coaching account");
          return { uploads: await coachService.uploads().list(coachId) };
        },
        {
          response: {
            200: t.Object({ uploads: t.Array(UploadViewSchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .post(
        "/uploads",
        async ({ body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const coachId = await coachService.leaderIdFor(currentUserId);
          if (!coachId) throw new ForbiddenError("Not a coaching account");
          const asked = await coachService.uploads().request({
            ...body,
            coachId,
            byUserId: currentUserId,
            byAdmin: false,
          });
          if (!asked.ok) throw refuse("POST /coach/uploads", asked.refusal);
          const { ok: _ok, ...parts } = asked;
          return parts;
        },
        {
          transform: requireSession(),
          body: UploadRequestBodySchema,
          response: {
            200: UploadPartsSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .post(
        "/uploads/:id/parts",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const coachId = await coachService.leaderIdFor(currentUserId);
          if (!coachId) throw new ForbiddenError("Not a coaching account");
          const parts = await coachService
            .uploads()
            .refreshParts(params.id, coachId);
          if (!parts)
            throw refuse("POST /coach/uploads/:id/parts", "unknown-upload");
          return parts;
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          response: {
            200: UploadPartsSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .post(
        "/uploads/:id/complete",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const coachId = await coachService.leaderIdFor(currentUserId);
          if (!coachId) throw new ForbiddenError("Not a coaching account");
          const done = await coachService
            .uploads()
            .complete(params.id, coachId);
          if (!done.ok)
            throw refuse("POST /coach/uploads/:id/complete", done.refusal);
          return { status: done.status };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          response: {
            200: t.Object({ status: UploadViewSchema.properties.status }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .get(
        "/trends",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const trends = await coachService.getTrends(currentUserId);
          if (!trends) throw new ForbiddenError("Not a coaching account");
          return trends;
        },
        {
          response: {
            200: TrendsSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // The signed-in leader's own monthly summary (full parity with the
      // individual monthly PDF) for a YYYY-MM month.
      .get(
        "/monthly-summary",
        async ({ query, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const month = (query.month ?? "").trim();
          if (!/^\d{4}-\d{2}$/.test(month))
            throw new ValidationError("month must be YYYY-MM");
          const data = await coachService.getMyMonthlySummary(
            currentUserId,
            month,
          );
          if (!data) throw new ForbiddenError("Not a coaching account");
          return data;
        },
        {
          transform: requireSession(),
          query: t.Object({ month: t.String() }),
          response: {
            200: LeaderMonthlyResponseSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .put(
        "/zoom-link",
        async ({ body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const zoomLink = body.zoomLink.trim();
          // Accept empty (clear) or a well-formed http(s) URL.
          if (zoomLink && !/^https?:\/\/\S+$/i.test(zoomLink)) {
            throw new ForbiddenError("Enter a valid http(s) link");
          }
          const saved = await coachService.setZoomLink(currentUserId, zoomLink);
          if (saved === null)
            throw new ForbiddenError("Not a coaching account");
          return { zoomLink: saved };
        },
        {
          transform: requireSession(),
          body: UpdateZoomLinkDto,
          response: {
            200: t.Object({ zoomLink: t.String() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .put(
        "/affiliated-church",
        async ({ body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const affiliatedChurch = body.affiliatedChurch.trim();
          const saved = await coachService.setAffiliatedChurch(
            currentUserId,
            affiliatedChurch,
          );
          if (saved === null)
            throw new ForbiddenError("Not a coaching account");
          return { affiliatedChurch: saved };
        },
        {
          transform: requireSession(),
          body: UpdateAffiliatedChurchDto,
          response: {
            200: t.Object({ affiliatedChurch: t.String() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .put(
        "/bible-coach",
        async ({ body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const bibleCoach = body.bibleCoach.trim();
          const saved = await coachService.setBibleCoach(
            currentUserId,
            bibleCoach,
          );
          if (saved === null)
            throw new ForbiddenError("Not a coaching account");
          return { bibleCoach: saved };
        },
        {
          transform: requireSession(),
          body: UpdateBibleCoachDto,
          response: {
            200: t.Object({ bibleCoach: t.String() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // ─── Classes (many per leader) ──────────────────────────────────────
      // The leader registers each study they run. Each class's zoom_link is a
      // meeting the Notetaker bot joins; the program admin reads the whole set
      // via GET /coach/admin/classes.
      .get(
        "/classes",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const classes = await coachService.getClasses(currentUserId);
          if (classes === null)
            throw new ForbiddenError("Not a coaching account");
          return { classes };
        },
        {
          response: {
            200: t.Object({ classes: t.Array(CoachClassSchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .post(
        "/classes",
        async ({ body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const input = normalizeClassBody(body);
          const created = await coachService.addClass(currentUserId, input, {
            createZoomMeeting: body.createZoomMeeting === true,
          });
          if (created === null)
            throw new ForbiddenError("Not a coaching account");
          return { class: created };
        },
        {
          transform: requireSession(),
          body: CoachClassDto,
          response: {
            200: t.Object({ class: CoachClassSchema }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...ConflictResponse,
          },
        },
      )
      .put(
        "/classes/:id",
        async ({ params, body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const input = normalizeClassBody(body);
          const updated = await coachService.updateClass(
            currentUserId,
            params.id,
            input,
            { syncZoom: body.syncZoom === true },
          );
          if (updated === null) {
            // Either not a coach or the class id isn't theirs. Distinguish so
            // the client shows the right message.
            if (!(await coachService.ownsClasses(currentUserId)))
              throw new ForbiddenError("Not a coaching account");
            throw new NotFoundError("Class not found");
          }
          return { class: updated };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          body: CoachClassDto,
          response: {
            200: t.Object({ class: CoachClassSchema }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .delete(
        "/classes/:id",
        async ({ params, query, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const result = await coachService.removeClass(
            currentUserId,
            params.id,
            {
              deleteZoomMeeting:
                query.deleteZoomMeeting === "true" ||
                query.deleteZoomMeeting === "1",
            },
          );
          if (result === "not_coach")
            throw new ForbiddenError("Not a coaching account");
          if (result === "not_found")
            throw new NotFoundError("Class not found");
          return { success: true };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          // "true": the class's Zoom meeting, in the coach's connected account,
          // is deleted first (notetaker D31).
          query: t.Object({ deleteZoomMeeting: t.Optional(t.String()) }),
          response: {
            200: t.Object({ success: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      // A class's recordings page (D33): a new link (the old one stops
      // working) or off. The leader's own class.
      .post(
        "/classes/:id/share-link",
        async ({ params, body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const updated = await coachService.setClassSharing(
            currentUserId,
            params.id,
            body.action,
          );
          if (updated === null) {
            if (!(await coachService.ownsClasses(currentUserId)))
              throw new ForbiddenError("Not a coaching account");
            throw new NotFoundError("Class not found");
          }
          return { class: updated };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          body: t.Object({ action: t.UnionEnum(["new", "off"]) }),
          response: {
            200: t.Object({ class: CoachClassSchema }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      // Whether the leader's Zoom account is connected to the notetaker, so
      // Class Setup can suggest connecting it (the bot then joins as the
      // leader's guest, without anyone admitting it).
      .get(
        "/notetaker/status",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const status = await coachService.notetakerStatus(currentUserId);
          if (!status) throw new ForbiddenError("Not a coaching account");
          // portalConnectUrl is the account's own signed link (notetaker D32).
          return { ...status, connectUrl: NOTETAKER_CONNECT_URL };
        },
        {
          response: {
            200: NotetakerStatusSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // The leader's own scheduled Zoom meetings, so they can pick the ones
      // the bot records without retyping the link and times.
      .get(
        "/notetaker/meetings",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const meetings = await coachService.notetakerMeetings(currentUserId);
          if (!meetings) throw new ForbiddenError("Not a coaching account");
          return meetings;
        },
        {
          response: {
            200: NotetakerMeetingsSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // What the bot did for each of the leader's classes: next start, latest
      // runs, and why one failed.
      .get(
        "/notetaker/activity",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const activity =
            await coachService.notetakerActivityFor(currentUserId);
          if (!activity) throw new ForbiddenError("Not a coaching account");
          return activity;
        },
        {
          response: {
            200: NotetakerActivitySchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // The leader disconnects their Zoom account from the notetaker, without
      // going to Zoom's settings. Only accounts on their own addresses.
      .post(
        "/notetaker/disconnect",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          const result =
            await coachService.notetakerDisconnectFor(currentUserId);
          if (!result) throw new ForbiddenError("Not a coaching account");
          return result;
        },
        {
          response: {
            200: NotetakerDisconnectSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // ─── Admin oversight (program admins only) ──────────────────────────
      // Every /coach/admin/* route requires isAdmin(); non-admin coaches get
      // 403 so the web client keeps them in their own dashboard.
      //
      // Pending re-share requests (tasks 6.3b, 8.5a). Admin-guarded because
      // sending emails a leader in VerseMate's name: an unguarded endpoint
      // would let anyone who knows a session id do that.
      // Dimension review and correction (task 5.7). Admin-guarded: it changes
      // the score a leader will be shown.
      .get(
        "/admin/reports/:reportId/review",
        async ({ store: { coachService }, currentUserId, params }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const state = await coachService.reviewReport(params.reportId);
          if (!state)
            throw refuse(
              "GET /coach/admin/reports/:reportId/review",
              "unknown-report",
            );
          return state;
        },
        {
          response: {
            200: ReviewStateSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .post(
        "/admin/reports/:reportId/dimensions/:dimensionN",
        async ({ store: { coachService }, currentUserId, params, body }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const dimensionN = Number(params.dimensionN);
          if (
            !/^\d+$/.test(params.dimensionN) ||
            dimensionN < 1 ||
            dimensionN > 12
          )
            throw refuse(
              "POST /coach/admin/reports/:reportId/dimensions/:dimensionN",
              "invalid-dimension",
            );
          const result = await coachService.correctDimension({
            reportId: params.reportId,
            dimensionN,
            score: body.score ?? null,
            rationale: body.rationale,
            correctedByUserId: currentUserId,
          });
          if (!result.ok)
            throw refuse(
              "POST /coach/admin/reports/:reportId/dimensions/:dimensionN",
              result.refusal ?? "unknown",
            );
          return {
            base: result.base ?? 0,
            score: result.score ?? 0,
            status: result.status?.label ?? "",
          };
        },
        {
          transform: requireSession(),
          body: t.Object({
            score: t.Union([t.Null(), t.Integer({ minimum: 1, maximum: 5 })]),
            rationale: t.String({ maxLength: 4000 }),
          }),
          response: {
            200: t.Object({
              base: t.Number(),
              score: t.Number(),
              status: t.String(),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .put(
        "/admin/reports/:reportId/first-lesson",
        async ({ store: { coachService }, currentUserId, params, body }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return revisionResponse(
            "PUT /coach/admin/reports/:reportId/first-lesson",
            await coachService.setFirstLesson({
              reportId: params.reportId,
              firstLesson: body.firstLesson,
              score: body.score ?? null,
              rationale: body.rationale,
              bigIdeasReview: body.bigIdeasReview,
              byUserId: currentUserId,
            }),
          );
        },
        {
          transform: requireSession(),
          body: t.Object({
            firstLesson: t.Boolean(),
            score: t.Optional(
              t.Union([t.Integer({ minimum: 1, maximum: 5 }), t.Null()]),
            ),
            rationale: t.Optional(t.String({ maxLength: 4000 })),
            bigIdeasReview: t.Optional(BigIdeasReviewRowSchema),
          }),
          response: {
            200: RevisionResultSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .put(
        "/admin/reports/:reportId/improvements",
        async ({ store: { coachService }, currentUserId, params, body }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return revisionResponse(
            "PUT /coach/admin/reports/:reportId/improvements",
            await coachService.editImprovements({
              reportId: params.reportId,
              improvements: body.improvements,
              improvementsProse: body.improvementsProse,
              byUserId: currentUserId,
            }),
          );
        },
        {
          transform: requireSession(),
          body: ImprovementsEditBodySchema,
          response: {
            200: RevisionResultSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .post(
        "/admin/reports/:reportId/amend",
        async ({ store: { coachService }, currentUserId, params, body }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return revisionResponse(
            "POST /coach/admin/reports/:reportId/amend",
            await coachService.amendReport({
              reportId: params.reportId,
              amendment: body,
              byUserId: currentUserId,
            }),
          );
        },
        {
          transform: requireSession(),
          body: AmendmentBodySchema,
          response: {
            200: RevisionResultSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .get(
        "/admin/reports/:reportId/revisions",
        async ({ store: { coachService }, currentUserId, params }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return {
            revisions: (await coachService.listRevisions(params.reportId)).map(
              (entry) =>
                entry.kind === "revision"
                  ? {
                      ...entry,
                      amendedAt: isoDate(entry.amendedAt),
                      sentAt: isoDateOrNull(entry.sentAt),
                    }
                  : { ...entry, editedAt: isoDate(entry.editedAt) },
            ),
          };
        },
        {
          response: {
            200: RevisionsSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .post(
        "/admin/reports/:reportId/revision/send",
        async ({ store: { coachService }, currentUserId, params }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const result = await coachService.sendRevision(params.reportId);
          if (
            result.refusal &&
            result.refusal in
              COACH_REFUSALS[
                "POST /coach/admin/reports/:reportId/revision/send"
              ]
          )
            throw refuse(
              "POST /coach/admin/reports/:reportId/revision/send",
              result.refusal,
            );
          return result;
        },
        {
          response: {
            200: RevisionSendSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .post(
        "/admin/reports/:reportId/revision/requeue",
        async ({ store: { coachService }, currentUserId, params }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          if (!(await coachService.requeueRevision(params.reportId)))
            throw refuse(
              "POST /coach/admin/reports/:reportId/revision/requeue",
              "nothing-to-requeue",
            );
          return { requeued: true };
        },
        {
          response: {
            200: t.Object({ requeued: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      // Recording-bot coverage, the gate task 9.1 reads before retiring the
      // old host (task 4.7).
      .get(
        "/admin/coverage",
        async ({ store: { coachService }, currentUserId, query }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const report = await coachService.assessCoverage(
            query.windowDays ?? 30,
          );
          return {
            windowDays: report.windowDays,
            allCovered: report.allCovered,
            leaders: report.leaders,
          };
        },
        {
          transform: requireSession(),
          query: t.Object({
            windowDays: t.Optional(t.Numeric({ minimum: 1, maximum: 365 })),
          }),
          response: {
            200: CoverageReportSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .get(
        "/admin/parallel-run/comparison",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return coachService.parallelRunComparison();
        },
        {
          response: {
            200: ParallelRunComparisonSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // The notetaker shadow beside the Fireflies bot, class by class. Answers
      // with the shadow off too: `enabled` says so, and what it recorded
      // before stays readable.
      .get(
        "/admin/notetaker/comparison",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return coachService.notetakerComparison();
        },
        {
          response: {
            200: NotetakerComparisonSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .post(
        "/admin/leaders/:id/not-teaching",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          if (
            !(await coachService.setNotTeaching(params.id, true, currentUserId))
          )
            throw refuse(
              "POST /coach/admin/leaders/:id/not-teaching",
              "unknown-leader",
            );
          return { attested: true };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          response: {
            200: t.Object({ attested: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .delete(
        "/admin/leaders/:id/not-teaching",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          if (
            !(await coachService.setNotTeaching(
              params.id,
              false,
              currentUserId,
            ))
          )
            throw refuse(
              "DELETE /coach/admin/leaders/:id/not-teaching",
              "unknown-leader",
            );
          return { attested: false };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          response: {
            200: t.Object({ attested: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .get(
        "/admin/uploads/classes",
        async ({ query, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const classes = await coachService
            .uploads()
            .classesFor(query.coachId);
          if (!classes)
            throw refuse("GET /coach/admin/uploads/classes", "unknown-leader");
          return { classes };
        },
        {
          transform: requireSession(),
          query: t.Object({ coachId: t.String({ maxLength: 200 }) }),
          response: {
            200: t.Object({ classes: t.Array(UploadClassSchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .get(
        "/admin/uploads",
        async ({ query, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return {
            uploads: await coachService.uploads().list(query.coachId ?? null),
          };
        },
        {
          transform: requireSession(),
          query: t.Object({
            coachId: t.Optional(t.String({ maxLength: 200 })),
          }),
          response: {
            200: t.Object({ uploads: t.Array(UploadViewSchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .post(
        "/admin/uploads",
        async ({ body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const { coachId, replace, ...file } = body;
          const asked = await coachService.uploads().request({
            ...file,
            coachId,
            replace: replace === true,
            byUserId: currentUserId,
            byAdmin: true,
          });
          if (!asked.ok)
            throw refuse("POST /coach/admin/uploads", asked.refusal);
          const { ok: _ok, ...parts } = asked;
          return parts;
        },
        {
          transform: requireSession(),
          body: t.Composite([
            UploadRequestBodySchema,
            t.Object({
              coachId: t.String({ maxLength: 200 }),
              replace: t.Optional(t.Boolean()),
            }),
          ]),
          response: {
            200: UploadPartsSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .post(
        "/admin/uploads/:id/parts",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const parts = await coachService
            .uploads()
            .refreshParts(params.id, null);
          if (!parts)
            throw refuse(
              "POST /coach/admin/uploads/:id/parts",
              "unknown-upload",
            );
          return parts;
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          response: {
            200: UploadPartsSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .post(
        "/admin/uploads/:id/complete",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const done = await coachService.uploads().complete(params.id, null);
          if (!done.ok)
            throw refuse(
              "POST /coach/admin/uploads/:id/complete",
              done.refusal,
            );
          return { status: done.status };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          response: {
            200: t.Object({ status: UploadViewSchema.properties.status }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .get(
        "/admin/duplicates",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return {
            duplicates: await coachService.uploads().likelyDuplicates(),
          };
        },
        {
          response: {
            200: t.Object({ duplicates: t.Array(LikelyDuplicateSchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .post(
        "/admin/duplicates/:sourceSessionId/dismiss",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          if (
            !(await coachService
              .uploads()
              .dismissDuplicate(params.sourceSessionId))
          )
            throw refuse(
              "POST /coach/admin/duplicates/:sourceSessionId/dismiss",
              "not-a-duplicate",
            );
          return { dismissed: true };
        },
        {
          transform: requireSession(),
          params: t.Object({ sourceSessionId: t.String() }),
          response: {
            200: t.Object({ dismissed: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .post(
        "/admin/duplicates/:sourceSessionId/score",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const scored = await coachService
            .uploads()
            .scoreInstead(params.sourceSessionId);
          if (!scored.ok)
            throw refuse(
              "POST /coach/admin/duplicates/:sourceSessionId/score",
              scored.refusal,
              scored.refusal === "shown-to-leader" &&
                "copyOfRecord" in scored &&
                scored.copyOfRecord
                ? {
                    message: `A leader can already see the report of ${scored.copyOfRecord}, the class meeting's copy of record, so another copy cannot replace it`,
                  }
                : {},
            );
          return { queued: true };
        },
        {
          transform: requireSession(),
          params: t.Object({ sourceSessionId: t.String() }),
          response: {
            200: t.Object({ queued: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .get(
        "/admin/identity-audit",
        async ({ store, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await store.coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return new CoachIdentityService(store.db, store.notification).audit();
        },
        {
          response: {
            200: IdentityAuditSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .get(
        "/admin/admins",
        async ({ store, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await store.coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return {
            admins: await new CoachIdentityService(store.db, null).listAdmins(),
          };
        },
        {
          response: {
            200: t.Object({
              admins: t.Array(
                t.Object({
                  email: t.String(),
                  bound: t.Boolean(),
                  grantedAt: t.String(),
                }),
              ),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .post(
        "/admin/admins",
        async ({ body, store, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await store.coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const granted = await new CoachIdentityService(
            store.db,
            null,
          ).grantAdmin(body.email, currentUserId);
          if (!granted.ok)
            throw refuse("POST /coach/admin/admins", granted.refusal);
          return { granted: true };
        },
        {
          transform: requireSession(),
          body: t.Object({ email: t.String({ maxLength: 254 }) }),
          response: {
            200: t.Object({ granted: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...ConflictResponse,
          },
        },
      )
      .delete(
        "/admin/admins/:email",
        async ({ params, store, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await store.coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const revoked = await new CoachIdentityService(
            store.db,
            null,
          ).revokeAdmin(params.email);
          if (!revoked.ok)
            throw refuse("DELETE /coach/admin/admins/:email", revoked.refusal);
          return { revoked: true };
        },
        {
          transform: requireSession(),
          params: t.Object({ email: t.String() }),
          response: {
            200: t.Object({ revoked: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .post(
        "/admin/host-reports/import",
        async ({ body, store, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await store.coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const importer = new CoachHostImportService(store.db);
          return "narratives" in body
            ? importer.importNarratives(body, currentUserId)
            : importer.importEntry(body, currentUserId);
        },
        {
          transform: requireSession(),
          body: t.Union([
            t.Object(
              {
                slug: t.String({ minLength: 1, maxLength: 200 }),
                reports: t.Array(t.Record(t.String(), t.Unknown())),
                monthlySummaries: t.Optional(t.Record(t.String(), t.Unknown())),
              },
              { additionalProperties: false },
            ),
            t.Object(
              {
                narratives: t.Record(
                  t.String(),
                  t.Object({
                    executiveSummary: t.Optional(t.Unknown()),
                    trends: t.Optional(t.Unknown()),
                  }),
                ),
              },
              { additionalProperties: false },
            ),
          ]),
          response: {
            200: HostImportAnswerSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .get(
        "/admin/host-reports/:reportId/live",
        async ({ params, store, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await store.coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return new CoachHostImportService(store.db).isLive(params.reportId);
        },
        {
          transform: requireSession(),
          params: t.Object({ reportId: t.String({ maxLength: 300 }) }),
          response: {
            200: t.Object({
              live: t.Boolean(),
              leader: t.Union([t.String(), t.Null()]),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .post(
        "/admin/identity-nudges",
        async ({ store, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await store.coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const result = await new CoachIdentityService(
            store.db,
            store.notification,
          ).nudge();
          if (result.refusal)
            throw refuse("POST /coach/admin/identity-nudges", result.refusal);
          return result;
        },
        {
          response: {
            200: t.Object({
              sent: t.Array(t.String()),
              skipped: t.Array(t.String()),
              failed: t.Array(t.String()),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...ConflictResponse,
          },
        },
      )
      .get(
        "/admin/monthly-reports",
        async ({ query, store, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await store.coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const rows = await new CoachMonthlyService(
            store.db,
            () => getAiProvider(),
            store.notification,
          ).list(query.month);
          return { reports: rows as never };
        },
        {
          transform: requireSession(),
          query: t.Object({ month: t.Optional(t.String({ maxLength: 7 })) }),
          response: {
            200: t.Object({ reports: t.Array(MonthlyReportRowSchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .put(
        "/admin/monthly-reports/:id",
        async ({ params, body, store, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await store.coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const id = Number(params.id);
          const edited = Number.isInteger(id)
            ? await new CoachMonthlyService(
                store.db,
                () => getAiProvider(),
                store.notification,
              ).edit(id, body)
            : ({ ok: false, refusal: "unknown-summary" } as const);
          if (!edited.ok)
            throw refuse(
              "PUT /coach/admin/monthly-reports/:id",
              edited.refusal,
            );
          return { edited: true };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          body: MonthlyReportEditSchema,
          response: {
            200: t.Object({ edited: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .post(
        "/admin/monthly-reports/:id/release",
        async ({ params, store, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await store.coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const id = Number(params.id);
          const released = Number.isInteger(id)
            ? await new CoachMonthlyService(
                store.db,
                () => getAiProvider(),
                store.notification,
              ).release(id)
            : ({ released: false, refusal: "unknown-summary" } as const);
          if (!released.released)
            throw refuse(
              "POST /coach/admin/monthly-reports/:id/release",
              released.refusal,
            );
          return { released: true, sent: released.sent };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          response: {
            200: t.Object({ released: t.Boolean(), sent: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .post(
        "/admin/monthly-reports/produce",
        async ({ body, store, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await store.coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          if (!/^\d{4}-\d{2}$/.test(body.month))
            throw refuse(
              "POST /coach/admin/monthly-reports/produce",
              "invalid-month",
            );
          return new CoachMonthlyService(
            store.db,
            () => getAiProvider(),
            store.notification,
          ).produce(body.month);
        },
        {
          transform: requireSession(),
          body: t.Object({ month: t.String({ maxLength: 7 }) }),
          response: {
            200: t.Object({ produced: t.Number() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .get(
        "/admin/rotating-classes",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return { classes: await coachService.listRotatingClasses() };
        },
        {
          response: {
            200: t.Object({ classes: t.Array(RotatingClassSchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .post(
        "/admin/rotating-classes",
        async ({ body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          if (!isEmailAddress(body.groupEmail.trim().toLowerCase()))
            throw refuse(
              "POST /coach/admin/rotating-classes",
              "invalid-address",
            );
          const saved = await coachService.saveRotatingClass(body);
          if (!saved.ok)
            throw refuse("POST /coach/admin/rotating-classes", saved.refusal);
          return { id: saved.id };
        },
        {
          transform: requireSession(),
          body: RotatingClassBodySchema,
          response: {
            200: t.Object({ id: t.Number() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .put(
        "/admin/rotating-classes/:id",
        async ({ params, body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          if (!isEmailAddress(body.groupEmail.trim().toLowerCase()))
            throw refuse(
              "PUT /coach/admin/rotating-classes/:id",
              "invalid-address",
            );
          const id = Number(params.id);
          const saved = Number.isInteger(id)
            ? await coachService.saveRotatingClass(body, id)
            : ({ ok: false, refusal: "unknown-class" } as const);
          if (!saved.ok)
            throw refuse(
              "PUT /coach/admin/rotating-classes/:id",
              saved.refusal,
            );
          return { id: saved.id };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          body: RotatingClassBodySchema,
          response: {
            200: t.Object({ id: t.Number() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .put(
        "/admin/leaders/:id/rotating-only",
        async ({ params, body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          if (
            !(await coachService.setRotatingOnly(params.id, body.rotatingOnly))
          )
            throw refuse(
              "PUT /coach/admin/leaders/:id/rotating-only",
              "unknown-leader",
            );
          return { rotatingOnly: body.rotatingOnly };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          body: t.Object({ rotatingOnly: t.Boolean() }),
          response: {
            200: t.Object({ rotatingOnly: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .get(
        "/admin/reshares",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return {
            requests: (await coachService.listPendingReshares()).map(
              (request) => ({
                ...request,
                sessionStartedAt: isoDateOrNull(request.sessionStartedAt),
                requestedAt: isoDate(request.requestedAt),
              }),
            ),
          };
        },
        {
          response: {
            200: t.Object({
              requests: t.Array(
                t.Object({
                  sourceSessionId: t.String(),
                  coachId: t.Union([t.String(), t.Null()]),
                  title: t.String(),
                  sessionDate: t.String(),
                  sessionStartedAt: DateTimeOrNull,
                  requestedAt: DateTime,
                  attempts: t.Number(),
                  asked: t.Boolean(),
                  parallelRun: t.Boolean(),
                }),
              ),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .get(
        "/admin/pipeline-failures",
        async ({ store: { coachService }, currentUserId, query }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const limit = query.limit ?? PIPELINE_FAILURES_PAGE;
          const offset = query.offset ?? 0;
          const page = await coachService.listPipelineFailures({
            limit,
            offset,
          });
          return {
            ...page,
            sessions: page.sessions.map((session) => ({
              ...session,
              sessionStartedAt: isoDateOrNull(session.sessionStartedAt),
              updatedAt: isoDate(session.updatedAt),
            })),
            limit,
            offset,
          };
        },
        {
          transform: requireSession(),
          query: t.Object({
            limit: t.Optional(
              t.Numeric({ minimum: 1, maximum: PIPELINE_FAILURES_MAX }),
            ),
            offset: t.Optional(t.Numeric({ minimum: 0 })),
          }),
          response: {
            200: t.Object({
              total: t.Number(),
              limit: t.Number(),
              offset: t.Number(),
              sessions: t.Array(
                t.Object({
                  sourceSessionId: t.String(),
                  coachId: t.Union([t.String(), t.Null()]),
                  title: t.String(),
                  sessionDate: t.String(),
                  sessionStartedAt: DateTimeOrNull,
                  state: t.String(),
                  attempts: t.Number(),
                  reportId: t.Union([t.String(), t.Null()]),
                  reason: t.Union([t.String(), t.Null()]),
                  holdKind: t.Union([t.UnionEnum(HOLD_KINDS), t.Null()]),
                  coldRecall: t.Optional(t.Array(t.String())),
                  action: t.Union([
                    t.Literal("release"),
                    t.Literal("requeue"),
                    t.Literal("attribute"),
                    t.Null(),
                  ]),
                  parallelRun: t.Boolean(),
                  updatedAt: DateTime,
                }),
              ),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .post(
        "/admin/reports/:reportId/release",
        async ({ store: { coachService }, currentUserId, params }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const result = await coachService.releaseHeldReport(params.reportId);
          if (
            result.refusal &&
            result.refusal in
              COACH_REFUSALS["POST /coach/admin/reports/:reportId/release"]
          )
            throw refuse(
              "POST /coach/admin/reports/:reportId/release",
              result.refusal,
              result.copyOfRecord
                ? { message: supersededMessage(result.copyOfRecord) }
                : {},
            );
          return result;
        },
        {
          response: {
            200: t.Object({
              delivered: t.Boolean(),
              refusal: t.Optional(t.String()),
              violations: t.Optional(t.Array(t.String())),
              coldRecall: t.Optional(t.Array(t.String())),
              skipped: t.Optional(t.Array(t.String())),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .post(
        "/admin/pipeline-failures/:sourceSessionId/requeue",
        async ({ store: { coachService }, currentUserId, params }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const requeued = await coachService.requeuePipelineFailure(
            params.sourceSessionId,
          );
          if (typeof requeued === "object")
            throw refuse(
              "POST /coach/admin/pipeline-failures/:sourceSessionId/requeue",
              "superseded",
              { message: supersededMessage(requeued.supersededBy) },
            );
          if (requeued === "parallel-run-session" || !requeued)
            throw refuse(
              "POST /coach/admin/pipeline-failures/:sourceSessionId/requeue",
              requeued === "parallel-run-session"
                ? "parallel-run-session"
                : "not-parked",
            );
          return { requeued: true };
        },
        {
          response: {
            200: t.Object({ requeued: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .post(
        "/admin/reshares/:sourceSessionId/send",
        async ({ store: { coachService }, currentUserId, params }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const result = await coachService.sendReshareRequest(
            params.sourceSessionId,
          );
          if (!result.sent)
            throw refuse(
              "POST /coach/admin/reshares/:sourceSessionId/send",
              result.refusal ?? "send-failed",
              result.copyOfRecord
                ? { message: supersededMessage(result.copyOfRecord) }
                : {},
            );
          return { sent: true };
        },
        {
          response: {
            200: t.Object({ sent: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .post(
        "/admin/reshares/:sourceSessionId/resolve",
        async ({ store: { coachService }, currentUserId, params }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const cleared = await coachService.resolveReshare(
            params.sourceSessionId,
          );
          if (!cleared)
            throw refuse(
              "POST /coach/admin/reshares/:sourceSessionId/resolve",
              "not-pending",
            );
          // The session re-enters retrieval; intake idempotence means the
          // report it eventually produces is not a duplicate.
          return { resolved: true };
        },
        {
          response: {
            200: t.Object({ resolved: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .get(
        "/admin/coaches",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return { coaches: await coachService.listCoaches() };
        },
        {
          response: {
            200: t.Object({ coaches: t.Array(CoachSummarySchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      .get(
        "/admin/coaches/:id/reports/summary",
        async ({ params, query, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          if (!(await coachService.getProfileById(params.id)))
            throw refuse(
              "GET /coach/admin/coaches/:id/reports/summary",
              "unknown-leader",
            );
          return coachService.getReportSummaries(
            params.id,
            { limit: query.limit, offset: query.offset },
            "admin",
          );
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          query: PageQuery,
          response: {
            200: SummaryPageSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .get(
        "/admin/coaches/:id/reports/:reportId",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const report = await coachService.getReportDetail(
            params.id,
            params.reportId,
            "admin",
          );
          if (!report)
            throw refuse(
              "GET /coach/admin/coaches/:id/reports/:reportId",
              "unknown-report",
            );
          return { report };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String(), reportId: t.String() }),
          response: {
            200: t.Object({ report: ReportSchema }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .get(
        "/admin/coaches/:id/trends",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const trends = await coachService.getTrendsById(params.id);
          if (!trends)
            throw refuse(
              "GET /coach/admin/coaches/:id/trends",
              "unknown-leader",
            );
          return trends;
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          response: {
            200: TrendsSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      // A specific leader's monthly summary (admin drill-in) for a YYYY-MM month.
      .get(
        "/admin/coaches/:id/monthly-summary",
        async ({ params, query, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const month = (query.month ?? "").trim();
          if (!/^\d{4}-\d{2}$/.test(month))
            throw refuse(
              "GET /coach/admin/coaches/:id/monthly-summary",
              "invalid-month",
            );
          const data = await coachService.getMonthlySummaryById(
            params.id,
            month,
          );
          if (!data)
            throw refuse(
              "GET /coach/admin/coaches/:id/monthly-summary",
              "unknown-leader",
            );
          return data;
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          query: t.Object({ month: t.String() }),
          response: {
            200: LeaderMonthlyResponseSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      // Every leader's classes + owner identity, the single feed the Fireflies
      // operator reads to configure which meeting links the bot auto-joins.
      .get(
        "/admin/classes",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return { classes: await coachService.listAllClasses() };
        },
        {
          response: {
            200: t.Object({ classes: t.Array(AdminCoachClassSchema) }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // An admin schedules, edits or removes a class for any leader, also one
      // who has not signed up yet: the class then waits under their roster id.
      .post(
        "/admin/classes",
        async ({ body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const { coachId, ...rest } = body;
          const created = await coachService.adminAddClass(
            coachId.trim(),
            normalizeClassBody(rest),
          );
          if (!created)
            throw refuse("POST /coach/admin/classes", "unknown-leader");
          return { class: created };
        },
        {
          transform: requireSession(),
          body: AdminCoachClassDto,
          response: {
            200: t.Object({ class: AdminCoachClassSchema }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .put(
        "/admin/classes/:id",
        async ({ params, body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const updated = await coachService.adminUpdateClass(
            params.id,
            normalizeClassBody(body),
          );
          if (!updated)
            throw refuse("PUT /coach/admin/classes/:id", "unknown-class");
          return { class: updated };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          body: CoachClassDto,
          response: {
            200: t.Object({ class: CoachClassSchema }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .post(
        "/admin/classes/:id/share-link",
        async ({ params, body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const updated = await coachService.adminSetClassSharing(
            params.id,
            body.action,
          );
          if (!updated)
            throw refuse(
              "POST /coach/admin/classes/:id/share-link",
              "unknown-class",
            );
          return { class: updated };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          body: t.Object({ action: t.UnionEnum(["new", "off"]) }),
          response: {
            200: t.Object({ class: CoachClassSchema }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .delete(
        "/admin/classes/:id",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          if (!(await coachService.adminRemoveClass(params.id)))
            throw refuse("DELETE /coach/admin/classes/:id", "unknown-class");
          return { success: true };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          response: {
            200: t.Object({ success: t.Boolean() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      // The notetaker's connected Zoom accounts and their scheduled meetings,
      // so an admin can pick the ones to record without the leader doing
      // anything more.
      .get(
        "/admin/notetaker/zoom",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const overview = await coachService.notetakerZoomOverview();
          return {
            available: overview !== null,
            connectUrl: NOTETAKER_CONNECT_URL,
            connections: overview?.connections ?? [],
            meetings: overview?.meetings ?? [],
          };
        },
        {
          response: {
            200: NotetakerZoomSchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // What the bot did for every class, for the admin's class schedule.
      .get(
        "/admin/notetaker/activity",
        async ({ store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          return coachService.notetakerActivityAll();
        },
        {
          response: {
            200: NotetakerActivitySchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      )
      // Add a leader by email (+ optional name/group). Sends an invite email.
      .post(
        "/admin/leaders",
        async ({ body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const email = body.email.trim().toLowerCase();
          if (!isEmailAddress(email))
            throw refuse("POST /coach/admin/leaders", "invalid-address");
          const result = await coachService.addLeader(currentUserId, {
            email,
            name: body.name,
            group: body.group,
            coachName: body.coachName,
          });
          if (result.ok) return { coach: result.coach };
          if (result.reason === "slug-taken")
            throw refuse("POST /coach/admin/leaders", "slug-taken", {
              message: `Another leader already uses the id "${result.slug}". Enter a different name.`,
              details: { slug: result.slug },
            });
          if (result.reason === "no-slug")
            throw refuse("POST /coach/admin/leaders", "no-slug");
          if (result.reason === "group-address")
            throw refuse("POST /coach/admin/leaders", "group-address");
          if (result.reason === "keyword-conflict")
            throw refuse("POST /coach/admin/leaders", "keyword-conflict", {
              details: { conflicts: result.conflicts },
              message: `Name refused: ${result.conflicts
                .map(
                  (c) => `it contains "${c.keyword}", a keyword of ${c.leader}`,
                )
                .join(
                  "; ",
                )}. Their sessions would be routed to that leader. Enter a different name or change that leader's keywords first.`,
            });
          throw refuse("POST /coach/admin/leaders", "email-taken");
        },
        {
          transform: requireSession(),
          body: AddLeaderDto,
          response: {
            200: t.Object({ coach: CoachSummarySchema }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...ConflictResponse,
          },
        },
      )
      .get(
        "/admin/leaders/:id/attribution",
        async ({ params, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const attribution = await coachService.getLeaderAttribution(
            params.id,
          );
          if (!attribution)
            throw refuse(
              "GET /coach/admin/leaders/:id/attribution",
              "unknown-leader",
            );
          return attribution;
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          response: {
            200: t.Object({
              titleMatch: t.Array(t.String()),
              altEmails: t.Array(t.String()),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      .put(
        "/admin/leaders/:id/attribution",
        async ({ params, body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          if (body.titleMatch.some((k) => k.trim().length < 3))
            throw refuse(
              "PUT /coach/admin/leaders/:id/attribution",
              "keyword-too-short",
            );
          const badAlt = body.altEmails.find(
            (e) => !isEmailAddress(e.trim().toLowerCase()),
          );
          if (badAlt !== undefined)
            throw refuse(
              "PUT /coach/admin/leaders/:id/attribution",
              "invalid-alternate-address",
              {
                message: `Alternate address "${badAlt}": ${EMAIL_RULE}`,
                details: { address: badAlt },
              },
            );
          const result = await coachService.setLeaderAttribution(params.id, {
            titleMatch: body.titleMatch,
            altEmails: body.altEmails,
          });
          if (result.ok === false && result.refusal === "keyword-conflict")
            throw refuse(
              "PUT /coach/admin/leaders/:id/attribution",
              "keyword-conflict",
              {
                details: { conflicts: result.conflicts },
                message: `Keywords refused: ${result.conflicts
                  .map(
                    (c) =>
                      `"${c.keyword}" is inside ${c.inside === "name" ? "the name" : "a keyword"} of ${c.leader}`,
                  )
                  .join("; ")}`,
              },
            );
          if (!result.ok)
            throw refuse(
              "PUT /coach/admin/leaders/:id/attribution",
              "unknown-leader",
            );
          return {
            titleMatch: result.titleMatch,
            altEmails: result.altEmails,
            resolved: result.resolved,
          };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          body: t.Object({
            titleMatch: t.Array(t.String({ maxLength: 100 }), {
              maxItems: 50,
            }),
            altEmails: t.Array(t.String({ maxLength: 254 }), { maxItems: 20 }),
          }),
          response: {
            200: t.Object({
              titleMatch: t.Array(t.String()),
              altEmails: t.Array(t.String()),
              resolved: t.Number(),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .put(
        "/admin/leaders/:id/email",
        async ({ params, body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const email = body.email.trim().toLowerCase();
          if (!isEmailAddress(email))
            throw refuse(
              "PUT /coach/admin/leaders/:id/email",
              "invalid-address",
            );
          const result = await coachService.updateLeaderEmail(
            params.id,
            email,
            {
              byUserId: currentUserId,
              confirm: body.confirm === true,
            },
          );
          if (result.ok)
            return {
              email: result.email,
              status: result.status,
              expiresAt: result.expiresAt,
              confirmationSent: result.confirmationSent,
            };
          throw refuse("PUT /coach/admin/leaders/:id/email", result.refusal);
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String() }),
          body: t.Object({
            email: t.String({ maxLength: 254 }),
            confirm: t.Optional(t.Boolean()),
          }),
          response: {
            200: t.Object({
              email: t.String(),
              status: t.Union([t.Literal("pending"), t.Literal("unchanged")]),
              expiresAt: t.Union([t.String(), t.Null()]),
              confirmationSent: t.Boolean(),
            }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      .post(
        "/admin/sessions/:sourceSessionId/attribute",
        async ({ params, body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const result = await coachService.reattributeSession(
            params.sourceSessionId,
            body.coachId,
            body.expectedCoachId,
          );
          if (result.ok) return { coachId: body.coachId, state: result.state };
          throw refuse(
            "POST /coach/admin/sessions/:sourceSessionId/attribute",
            result.refusal,
          );
        },
        {
          transform: requireSession(),
          params: t.Object({ sourceSessionId: t.String() }),
          body: t.Object({
            coachId: t.String({ minLength: 1 }),
            expectedCoachId: t.Union([t.String({ minLength: 1 }), t.Null()]),
          }),
          response: {
            200: t.Object({ coachId: t.String(), state: t.String() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      // Set / clear a session's recording URL.
      .put(
        "/admin/coaches/:id/reports/:reportId/recording",
        async ({ params, body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const recordingUrl = body.recordingUrl.trim();
          if (!isBlankOrHttpUrl(recordingUrl))
            throw refuse(
              "PUT /coach/admin/coaches/:id/reports/:reportId/recording",
              "invalid-link",
            );
          const saved = await coachService.setRecordingLink(
            params.id,
            params.reportId,
            recordingUrl,
          );
          if (saved === null)
            throw refuse(
              "PUT /coach/admin/coaches/:id/reports/:reportId/recording",
              "unknown-report",
            );
          return { recordingUrl: saved };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String(), reportId: t.String() }),
          body: UpdateRecordingLinkDto,
          response: {
            200: t.Object({ recordingUrl: t.String() }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
          },
        },
      )
      // Write a coaching note on a session, persisted + emailed to the leader.
      .post(
        "/admin/coaches/:id/reports/:reportId/notes",
        async ({ params, body, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const text = body.body.trim();
          if (!text)
            throw refuse(
              "POST /coach/admin/coaches/:id/reports/:reportId/notes",
              "empty-note",
            );
          const note = await coachService.addNote(
            params.id,
            params.reportId,
            currentUserId,
            text,
          );
          if (note === null || note === "held")
            throw refuse(
              "POST /coach/admin/coaches/:id/reports/:reportId/notes",
              note === "held" ? "held" : "unknown-report",
            );
          return { note };
        },
        {
          transform: requireSession(),
          params: t.Object({ id: t.String(), reportId: t.String() }),
          body: AddNoteDto,
          response: {
            200: t.Object({ note: NoteSchema }),
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
            ...NotFoundResponse,
            ...ConflictResponse,
          },
        },
      )
      // Program-wide + per-leader monthly analysis for a YYYY-MM month.
      .get(
        "/admin/monthly",
        async ({ query, store: { coachService }, currentUserId }) => {
          if (!currentUserId)
            throw new UnauthorizedError("Authentication required");
          if (!(await coachService.isAdmin(currentUserId)))
            throw new ForbiddenError("Admin access required");
          const month = (query.month ?? "").trim();
          if (!/^\d{4}-\d{2}$/.test(month))
            throw refuse("GET /coach/admin/monthly", "invalid-month");
          return coachService.getMonthly(month);
        },
        {
          transform: requireSession(),
          query: t.Object({ month: t.String() }),
          response: {
            200: MonthlySchema,
            ...StandardErrorResponses,
            ...UnauthorizedResponse,
            ...ForbiddenResponse,
          },
        },
      ),
  );

export type CoachPlugin = typeof plugin;

export default plugin;
