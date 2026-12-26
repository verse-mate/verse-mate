import { Elysia } from "elysia";
import { authDerive, authGuard } from "../auth/auth.utils";
import { createErrorHandler } from "../common/error-handler";
import { UnauthorizedError } from "../common/errors";
import {
  ForbiddenResponse,
  GuardedUnauthorizedResponse,
  NotFoundResponse,
  StandardErrorResponses,
  SuccessResponse,
} from "../common/response-schemas";
import shared from "../shared/shared.plugin";
import { CommentsService } from "./comments/comments.service";
import {
  BlockedResponse,
  CommentParams,
  CommentReportBody,
  LateHelpResponse,
  PersonParams,
  PersonReportBody,
  TermsBody,
} from "./moderation.schemas";
import { BlocksService } from "./people/blocks.service";
import { ReportsService } from "./reports/reports.service";

const TAGS = ["Comments"];
const PEOPLE_TAGS = ["People"];

const signedIn = (currentUserId: string | null) => {
  if (!currentUserId) throw new UnauthorizedError("Authentication required");
  return currentUserId;
};

const DONE = { success: true };

const Errors = { ...GuardedUnauthorizedResponse, ...StandardErrorResponses };

const Done = { 200: SuccessResponse, ...Errors };

const plugin = new Elysia()
  .use(shared)
  .onError(createErrorHandler("moderation plugin"))
  .state((state) => ({
    ...state,
    commentsService: new CommentsService(state.db, state.cache),
    reportsService: new ReportsService(state.db, state.cache),
    blocksService: new BlocksService(state.db),
  }))
  .guard(authGuard, (app) =>
    app
      .resolve({ as: "scoped" }, authDerive)
      .group("/comments", (app) =>
        app
          .post(
            "/terms",
            async ({ body, currentUserId, store: { commentsService } }) => {
              await commentsService.agree(
                signedIn(currentUserId),
                body.version,
              );
              return DONE;
            },
            {
              body: TermsBody,
              response: { ...Done, ...ForbiddenResponse },
              detail: {
                tags: TAGS,
                summary: "Agree to the terms",
                description:
                  "Asked for before the first comment and again when the terms change. TERMS_REQUIRED (403) when the version is not the current one, which details.version gives.",
              },
            },
          )
          .get(
            "/late-help",
            async ({ currentUserId, store: { commentsService } }) => ({
              comments: await commentsService.helpToShow(
                signedIn(currentUserId),
              ),
            }),
            {
              response: { 200: LateHelpResponse, ...Errors },
              detail: {
                tags: TAGS,
                summary: "Offers of help not shown yet",
                description:
                  "The caller's comments whose check answered late with an offer of help the app has not shown.",
              },
            },
          )
          .post(
            "/late-help/:commentId/shown",
            async ({ params, currentUserId, store: { commentsService } }) => {
              await commentsService.helpShown(
                signedIn(currentUserId),
                params.commentId,
              );
              return DONE;
            },
            {
              params: CommentParams,
              response: Done,
              detail: { tags: TAGS, summary: "An offer of help was shown" },
            },
          )
          .delete(
            "/:commentId",
            async ({ params, currentUserId, store: { commentsService } }) => {
              await commentsService.remove(
                signedIn(currentUserId),
                params.commentId,
              );
              return DONE;
            },
            {
              params: CommentParams,
              response: { ...Done, ...NotFoundResponse },
              detail: { tags: TAGS, summary: "Delete a comment of the caller" },
            },
          )
          .post(
            "/:commentId/reports",
            async ({
              params,
              body,
              currentUserId,
              store: { reportsService },
            }) => {
              await reportsService.reportComment(
                signedIn(currentUserId),
                params.commentId,
                body,
              );
              return DONE;
            },
            {
              params: CommentParams,
              body: CommentReportBody,
              response: { ...Done, ...NotFoundResponse },
              detail: {
                tags: TAGS,
                summary: "Report a comment",
                description:
                  "Once per person and comment: a second report changes nothing. The comment disappears for the caller, except when the reason is worried. TOO_MANY (429) past 20 reports in a day.",
              },
            },
          ),
      )
      .group("/people", (app) =>
        app
          .get(
            "/blocked",
            async ({ currentUserId, store: { blocksService } }) => ({
              people: await blocksService.list(signedIn(currentUserId)),
            }),
            {
              response: { 200: BlockedResponse, ...Errors },
              detail: {
                tags: PEOPLE_TAGS,
                summary: "People the caller has blocked",
              },
            },
          )
          .put(
            "/:personId/block",
            async ({ params, currentUserId, store: { blocksService } }) => {
              await blocksService.block(
                signedIn(currentUserId),
                params.personId,
              );
              return DONE;
            },
            {
              params: PersonParams,
              response: { ...Done, ...NotFoundResponse },
              detail: {
                tags: PEOPLE_TAGS,
                summary: "Block a person",
                description:
                  "Neither sees the other's comments, old or new, and the blocked person is not told.",
              },
            },
          )
          .delete(
            "/:personId/block",
            async ({ params, currentUserId, store: { blocksService } }) => {
              await blocksService.unblock(
                signedIn(currentUserId),
                params.personId,
              );
              return DONE;
            },
            {
              params: PersonParams,
              response: Done,
              detail: { tags: PEOPLE_TAGS, summary: "Unblock a person" },
            },
          )
          .post(
            "/:personId/reports",
            async ({
              params,
              body,
              currentUserId,
              store: { reportsService },
            }) => {
              await reportsService.reportPerson(
                signedIn(currentUserId),
                params.personId,
                body,
              );
              return DONE;
            },
            {
              params: PersonParams,
              body: PersonReportBody,
              response: { ...Done, ...NotFoundResponse },
              detail: {
                tags: PEOPLE_TAGS,
                summary: "Report a person",
                description:
                  "For their name, picture or behavior. Nothing changes on screen. TOO_MANY (429) past 20 reports in a day.",
              },
            },
          ),
      ),
  );

export type ModerationPlugin = typeof plugin;

export default plugin;
