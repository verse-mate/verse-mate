import { Elysia } from "elysia";
import { createErrorHandler } from "../common/error-handler";
import {
  NotFoundResponse,
  StandardErrorResponses,
} from "../common/response-schemas";
import shared from "../shared/shared.plugin";
import {
  CatalogQueryDto,
  SearchQueryDto,
  SlugParamsDto,
} from "./dto/reading-plans.dto";
import {
  CatalogResponseSchema,
  PlanDetailResponseSchema,
  SearchResponseSchema,
} from "./schemas/reading-plans-response.schema";
import { ReadingPlansService } from "./services/reading-plans.service";

const TAGS = ["Reading Plans"];

const plugin = new Elysia()
  .use(shared)
  .onError(createErrorHandler("reading-plans plugin"))
  .state((state) => ({
    ...state,
    readingPlansService: new ReadingPlansService(state.db),
  }))
  .group("/reading-plans", (app) =>
    app
      .get(
        "/catalog",
        ({ query, store: { readingPlansService } }) =>
          readingPlansService.catalog(query.lang),
        {
          query: CatalogQueryDto,
          response: { 200: CatalogResponseSchema, ...StandardErrorResponses },
          detail: {
            tags: TAGS,
            summary: "Reading plan catalog",
            description:
              "The active plans in their shelves, in order. Plans in the requested language, or English when there are none.",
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
              "Plans whose title or description contains every word of the query, at most 50.",
          },
        },
      )
      .get(
        "/plans/:slug",
        ({ params, store: { readingPlansService } }) =>
          readingPlansService.plan(params.slug),
        {
          params: SlugParamsDto,
          response: {
            200: PlanDetailResponseSchema,
            ...NotFoundResponse,
            ...StandardErrorResponses,
          },
          detail: {
            tags: TAGS,
            summary: "A reading plan",
            description:
              "The plan with every day and segment. A day with a devotional lists it as segment 0.",
          },
        },
      ),
  );

export type ReadingPlansPlugin = typeof plugin;

export default plugin;
