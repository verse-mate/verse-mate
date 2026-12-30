import { Elysia } from "elysia";
import { authDerive, authGuard } from "../auth/auth.utils";
import { createErrorHandler } from "../common/error-handler";
import { UnauthorizedError } from "../common/errors";
import {
  BooleanResponse,
  ConflictResponse,
  ForbiddenResponse,
  GuardedUnauthorizedResponse,
  NotFoundResponse,
  StandardErrorResponses,
} from "../common/response-schemas";
import { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import shared from "../shared/shared.plugin";
import {
  LanguageQueryDto,
  ProgressBodyDto,
  RunParamsDto,
  RunQueryDto,
  SearchQueryDto,
  SlugParamsDto,
  StartBodyDto,
  StopQueryDto,
  TodayBodyDto,
  TodayQueryDto,
} from "./dto/reading-plans.dto";
import {
  BadgesResponseSchema,
  CatalogResponseSchema,
  MyPlansResponseSchema,
  PlanDetailResponseSchema,
  ProgressResponseSchema,
  RunDetailResponseSchema,
  SearchResponseSchema,
  StartResponseSchema,
  StreakResponseSchema,
} from "./schemas/reading-plans-response.schema";
import { ReadingPlansService } from "./services/reading-plans.service";

const TAGS = ["Reading Plans"];

const signedIn = (currentUserId: string | null) => {
  if (!currentUserId) throw new UnauthorizedError("Authentication required");
  return currentUserId;
};

const RunErrors = {
  ...GuardedUnauthorizedResponse,
  ...NotFoundResponse,
  ...StandardErrorResponses,
};

const WRONG_DATE =
  " A device date more than one day away from today in UTC is refused with DATE_OUT_OF_RANGE.";

const plugin = new Elysia()
  .use(shared)
  .onError(createErrorHandler("reading-plans plugin"))
  .state((state) => ({
    ...state,
    readingPlansService: new ReadingPlansService(
      state.db,
      new FeatureFlagsService(state.db, state.cache),
    ),
  }))
  .group("/reading-plans", (app) =>
    app
      .get(
        "/catalog",
        ({ query, store: { readingPlansService } }) =>
          readingPlansService.catalog(query.lang),
        {
          query: LanguageQueryDto,
          response: { 200: CatalogResponseSchema, ...StandardErrorResponses },
          detail: {
            tags: TAGS,
            summary: "Reading plan catalog",
            description:
              "The active plans in their shelves, in order, the same for every language. language_code is the requested language when any plan has a name in it.",
          },
        },
      )
      .get(
        "/search",
        ({ query, store: { readingPlansService } }) =>
          readingPlansService.search(query.q, query.lang),
        {
          query: SearchQueryDto,
          response: { 200: SearchResponseSchema, ...StandardErrorResponses },
          detail: {
            tags: TAGS,
            summary: "Search reading plans",
            description:
              "Plans whose title or description contains every word of the query, in the requested language or in English, whatever the accents and capitals. At most 50.",
          },
        },
      )
      .get(
        "/plans/:slug",
        ({ params, query, store: { readingPlansService } }) =>
          readingPlansService.plan(params.slug, query.lang),
        {
          params: SlugParamsDto,
          query: LanguageQueryDto,
          response: {
            200: PlanDetailResponseSchema,
            ...NotFoundResponse,
            ...StandardErrorResponses,
          },
          detail: {
            tags: TAGS,
            summary: "A reading plan",
            description:
              "The plan with every day and segment. A day with a devotional lists it as segment 0. language_code is the language of its name.",
          },
        },
      ),
  )
  .guard(authGuard, (app) =>
    app
      .resolve({ as: "scoped" }, authDerive)
      .group("/reading-plans/me", (app) =>
        app
          .get(
            "",
            ({ currentUserId, query, store: { readingPlansService } }) =>
              readingPlansService.myPlans(
                signedIn(currentUserId),
                query.today,
                query.lang,
              ),
            {
              query: RunQueryDto,
              response: {
                200: MyPlansResponseSchema,
                ...GuardedUnauthorizedResponse,
                ...StandardErrorResponses,
              },
              detail: {
                tags: TAGS,
                summary: "My plans",
                description: `Active runs, most recently read first, completed runs, and the current streak.${WRONG_DATE}`,
              },
            },
          )
          .post(
            "",
            ({ currentUserId, body, query, store: { readingPlansService } }) =>
              readingPlansService.start(
                signedIn(currentUserId),
                body.slug,
                body.today,
                query.lang,
              ),
            {
              body: StartBodyDto,
              query: LanguageQueryDto,
              response: {
                200: StartResponseSchema,
                ...ConflictResponse,
                ...ForbiddenResponse,
                ...RunErrors,
              },
              detail: {
                tags: TAGS,
                summary: "Start a plan",
                description: `Starts the plan with day 1 on today. 409 PLAN_ALREADY_ACTIVE carries the open run's subscription_id in details. 403 FEATURE_DISABLED when Reading Plans are not turned on for the account.${WRONG_DATE}`,
              },
            },
          )
          .get(
            "/streak",
            ({ currentUserId, query, store: { readingPlansService } }) =>
              readingPlansService.streak(signedIn(currentUserId), query.today),
            {
              query: TodayQueryDto,
              response: {
                200: StreakResponseSchema,
                ...GuardedUnauthorizedResponse,
                ...StandardErrorResponses,
              },
              detail: {
                tags: TAGS,
                summary: "Reading streak",
                description: `Current and best streak of days with a plan day completed, and the last seven days.${WRONG_DATE}`,
              },
            },
          )
          .get(
            "/badges",
            ({ currentUserId, query, store: { readingPlansService } }) =>
              readingPlansService.badges(signedIn(currentUserId), query.today),
            {
              query: TodayQueryDto,
              response: {
                200: BadgesResponseSchema,
                ...GuardedUnauthorizedResponse,
                ...StandardErrorResponses,
              },
              detail: {
                tags: TAGS,
                summary: "Plan badges",
                description: `Plan Started and Plan Completed, with the level reached and the next one.${WRONG_DATE}`,
              },
            },
          )
          .get(
            "/:subscriptionId",
            ({
              currentUserId,
              params,
              query,
              store: { readingPlansService },
            }) =>
              readingPlansService.run(
                signedIn(currentUserId),
                params.subscriptionId,
                query.today,
                query.lang,
              ),
            {
              params: RunParamsDto,
              query: RunQueryDto,
              response: { 200: RunDetailResponseSchema, ...RunErrors },
              detail: {
                tags: TAGS,
                summary: "A plan run",
                description: `The run with each day's date, ticks and status. A stopped run answers 404 RUN_STOPPED.${WRONG_DATE}`,
              },
            },
          )
          .put(
            "/:subscriptionId/progress",
            ({ currentUserId, params, body, store: { readingPlansService } }) =>
              readingPlansService.setSegment(
                signedIn(currentUserId),
                params.subscriptionId,
                body,
                body.today,
              ),
            {
              params: RunParamsDto,
              body: ProgressBodyDto,
              response: {
                200: ProgressResponseSchema,
                ...ConflictResponse,
                ...RunErrors,
              },
              detail: {
                tags: TAGS,
                summary: "Tick or untick a segment",
                description: `Idempotent. Completing a day counts today as a reading day. A finished run answers 409 RUN_COMPLETED.${WRONG_DATE}`,
              },
            },
          )
          .post(
            "/:subscriptionId/catch-up",
            ({
              currentUserId,
              params,
              query,
              body,
              store: { readingPlansService },
            }) =>
              readingPlansService.catchUp(
                signedIn(currentUserId),
                params.subscriptionId,
                body.today,
                query.lang,
              ),
            {
              params: RunParamsDto,
              query: LanguageQueryDto,
              body: TodayBodyDto,
              response: {
                200: RunDetailResponseSchema,
                ...ConflictResponse,
                ...RunErrors,
              },
              detail: {
                tags: TAGS,
                summary: "Catch Me Up",
                description: `Moves the start so the last unbroken completed day falls on yesterday. 409 NOTHING_MISSED when no day is missed, and 409 SHARED_DATES in a shared plan with two people or more.${WRONG_DATE}`,
              },
            },
          )
          .delete(
            "/:subscriptionId",
            ({
              currentUserId,
              params,
              query,
              store: { readingPlansService },
            }) =>
              readingPlansService.stop(
                signedIn(currentUserId),
                params.subscriptionId,
                query.today,
                query.delete_comments,
              ),
            {
              params: RunParamsDto,
              query: StopQueryDto,
              response: {
                200: BooleanResponse,
                ...ConflictResponse,
                ...RunErrors,
              },
              detail: {
                tags: TAGS,
                summary: "Stop a plan",
                description: `Removes the run and its progress. Badges and reading days stay. In a shared plan it also takes the reader out, and their comments stay for the others unless delete_comments is true.${WRONG_DATE}`,
              },
            },
          ),
      ),
  );

export type ReadingPlansPlugin = typeof plugin;

export default plugin;
