import { Elysia } from "elysia";
import { adminGuard } from "../auth/admin.utils";
import { authDerive, authGuard, requireCurrentUser } from "../auth/auth.utils";
import { createErrorHandler } from "../common/error-handler";
import {
  ForbiddenResponse,
  GuardedUnauthorizedResponse,
  NotFoundResponse,
  StandardErrorResponses,
  SuccessResponse,
} from "../common/response-schemas";
import shared from "../shared/shared.plugin";
import { CommentsService } from "./comments/comments.service";
import { DecisionsService } from "./items/decisions.service";
import {
  BlockedResponse,
  CommentParams,
  CommentReportBody,
  CountResponse,
  DecidedBody,
  DecidedResponse,
  DecisionBody,
  DecisionResponse,
  Item,
  ItemParams,
  LateHelpResponse,
  PersonParams,
  PersonReportBody,
  QueueResponse,
  RestrictedResponse,
  TermsBody,
} from "./moderation.schemas";
import { BlocksService } from "./people/blocks.service";
import { RestrictedService } from "./people/restricted.service";
import { ReportsService } from "./reports/reports.service";

const TAGS = ["Comments"];
const PEOPLE_TAGS = ["People"];
const ADMIN_TAGS = ["Admin Moderation"];

const DONE = { success: true };

const Errors = { ...GuardedUnauthorizedResponse, ...StandardErrorResponses };

const Done = { 200: SuccessResponse, ...Errors };

const StaffErrors = { ...Errors, ...ForbiddenResponse };

const plugin = new Elysia()
  .use(shared)
  .onError(createErrorHandler("moderation plugin"))
  .state((state) => ({
    ...state,
    commentsService: new CommentsService(state.db, state.cache),
    reportsService: new ReportsService(state.db, state.cache),
    blocksService: new BlocksService(state.db),
    decisionsService: new DecisionsService(state.db),
    restrictedService: new RestrictedService(state.db),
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
                requireCurrentUser(currentUserId),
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
                requireCurrentUser(currentUserId),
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
                requireCurrentUser(currentUserId),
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
                requireCurrentUser(currentUserId),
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
                requireCurrentUser(currentUserId),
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
              people: await blocksService.list(
                requireCurrentUser(currentUserId),
              ),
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
                requireCurrentUser(currentUserId),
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
                requireCurrentUser(currentUserId),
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
                requireCurrentUser(currentUserId),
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
  )
  .guard(authGuard, (app) =>
    app
      .resolve({ as: "scoped" }, authDerive)
      .guard(adminGuard)
      .group("/admin/moderation", (app) =>
        app
          .get(
            "/count",
            ({ store: { decisionsService } }) => decisionsService.count(),
            {
              response: { 200: CountResponse, ...StaffErrors },
              detail: { tags: ADMIN_TAGS, summary: "How many items wait" },
            },
          )
          .get(
            "/items",
            async ({ store: { decisionsService } }) => ({
              items: await decisionsService.waiting(),
            }),
            {
              response: { 200: QueueResponse, ...StaffErrors },
              detail: {
                tags: ADMIN_TAGS,
                summary: "The items waiting for a decision",
                description:
                  "Urgent first, then the oldest, at most 500. Without the words of a comment or a note.",
              },
            },
          )
          .get(
            "/items/:itemId",
            ({ params, currentUserId, store: { decisionsService } }) =>
              decisionsService.show(
                params.itemId,
                requireCurrentUser(currentUserId),
              ),
            {
              params: ItemParams,
              response: { 200: Item, ...StaffErrors, ...NotFoundResponse },
              detail: {
                tags: ADMIN_TAGS,
                summary: "An item",
                description:
                  "The words, the person, the reports without who made them, and what can be decided: nothing when the item is about the caller. state names what was shown, and goes back with the decision.",
              },
            },
          )
          .post(
            "/items/:itemId/decisions",
            ({ params, body, currentUserId, store: { decisionsService } }) =>
              decisionsService.decide(
                params.itemId,
                requireCurrentUser(currentUserId),
                body,
              ),
            {
              params: ItemParams,
              body: DecisionBody,
              response: {
                200: DecisionResponse,
                ...StaffErrors,
                ...NotFoundResponse,
              },
              detail: {
                tags: ADMIN_TAGS,
                summary: "Decide an item, or decide it again",
                description:
                  "When the item is no longer in the state sent, nothing is applied and the answer carries the item as it is now. wrote is required when the item asks for it. stop_reason also stops the person from commenting.",
              },
            },
          )
          .post(
            "/decided",
            ({ body, store: { decisionsService } }) =>
              decisionsService.decided(body),
            {
              body: DecidedBody,
              response: { 200: DecidedResponse, ...StaffErrors },
              detail: {
                tags: ADMIN_TAGS,
                summary: "The decided items",
                description:
                  "Last decided first, 50 at a time: next goes back as before. search matches part of the person's name or email, and is in the body so that no name is written to an access log.",
              },
            },
          )
          .get(
            "/people",
            ({ currentUserId, store: { restrictedService } }) =>
              restrictedService.list(requireCurrentUser(currentUserId)),
            {
              response: { 200: RestrictedResponse, ...StaffErrors },
              detail: {
                tags: ADMIN_TAGS,
                summary: "People stopped from commenting or hidden",
              },
            },
          )
          .post(
            "/people/:personId/allow",
            async ({ params, currentUserId, store: { restrictedService } }) => {
              await restrictedService.allow(
                params.personId,
                requireCurrentUser(currentUserId),
              );
              return DONE;
            },
            {
              params: PersonParams,
              response: { ...Done, ...ForbiddenResponse },
              detail: {
                tags: ADMIN_TAGS,
                summary: "Let a person comment again",
              },
            },
          )
          .post(
            "/people/:personId/show",
            async ({ params, currentUserId, store: { restrictedService } }) => {
              await restrictedService.showAgain(
                params.personId,
                requireCurrentUser(currentUserId),
              );
              return DONE;
            },
            {
              params: PersonParams,
              response: { ...Done, ...ForbiddenResponse },
              detail: {
                tags: ADMIN_TAGS,
                summary: "Show a person's name and picture again",
              },
            },
          ),
      ),
  );

export type ModerationPlugin = typeof plugin;

export default plugin;
