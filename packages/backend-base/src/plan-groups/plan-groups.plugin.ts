import { Elysia } from "elysia";
import { authDerive, authGuard, requireCurrentUser } from "../auth/auth.utils";
import { createErrorHandler } from "../common/error-handler";
import {
  ConflictResponse,
  ForbiddenResponse,
  GuardedUnauthorizedResponse,
  NotFoundResponse,
  StandardErrorResponses,
  SuccessResponse,
} from "../common/response-schemas";
import { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import { createIpRateLimit } from "../middleware/rate-limit";
import { setCommentAudience } from "../moderation/comments/comment-audience";
import { CommentsService } from "../moderation/comments/comments.service";
import { LanguageQueryDto } from "../reading-plans/dto/reading-plans.dto";
import { ReadingPlansService } from "../reading-plans/services/reading-plans.service";
import shared from "../shared/shared.plugin";
import { GroupAudience } from "./group-audience";
import { GroupComments } from "./group-comments.service";
import {
  CommentBody,
  CommentResponse,
  CommentsResponse,
  DayParams,
  GroupParams,
  GroupResponse,
  InvitationParams,
  InvitationResponse,
  JoinBody,
  JoinResponse,
  LeaveBody,
  MemberParams,
  RunParams,
  StartWithFriendsBody,
  StartWithFriendsResponse,
  TodayBody,
  TodayQuery,
} from "./plan-groups.schemas";
import { PlanGroupsService } from "./plan-groups.service";

const TAGS = ["Plan Groups"];

const DONE = { success: true };

const invitationLimit = createIpRateLimit(120);

const Errors = {
  ...GuardedUnauthorizedResponse,
  ...NotFoundResponse,
  ...StandardErrorResponses,
};

const Refusals = { ...ConflictResponse, ...ForbiddenResponse, ...Errors };

const plugin = new Elysia()
  .use(shared)
  .onError(createErrorHandler("plan groups plugin"))
  .state((state) => {
    const flags = new FeatureFlagsService(state.db, state.cache);
    const audience = new GroupAudience(state.cache);
    setCommentAudience(audience);
    const groupComments = new GroupComments(
      state.db,
      audience,
      new CommentsService(state.db, state.cache),
    );
    return {
      ...state,
      groupComments,
      planGroupsService: new PlanGroupsService(
        state.db,
        flags,
        new ReadingPlansService(state.db, flags),
        groupComments,
      ),
    };
  })
  .get(
    "/plan-groups/invitations/:code",
    ({ params, query, store: { planGroupsService } }) =>
      planGroupsService.invitation(params.code, query.lang),
    {
      params: InvitationParams,
      query: LanguageQueryDto,
      beforeHandle: [invitationLimit],
      response: {
        200: InvitationResponse,
        ...NotFoundResponse,
        ...StandardErrorResponses,
      },
      detail: {
        tags: TAGS,
        summary: "An invitation to a shared plan",
        description:
          "Public. The host's first name, the plan, its first day and how many people are in. 404 INVITE_UNAVAILABLE for a link that was replaced or never existed, and for one whose plan is over.",
      },
    },
  )
  .guard(authGuard, (app) =>
    app.resolve({ as: "scoped" }, authDerive).group("/plan-groups", (app) =>
      app
        .post(
          "",
          ({ body, currentUserId, query, store: { planGroupsService } }) =>
            planGroupsService.start(
              requireCurrentUser(currentUserId),
              body,
              query.lang,
            ),
          {
            body: StartWithFriendsBody,
            query: LanguageQueryDto,
            response: { 200: StartWithFriendsResponse, ...Refusals },
            detail: {
              tags: TAGS,
              summary: "Start a plan with friends",
              description:
                "Starts the plan with day 1 on start_date, from today to 14 days ahead (400 START_DATE_OUT_OF_RANGE), and opens a shared plan with the reader as its host. 409 PLAN_ALREADY_ACTIVE carries the open run's subscription_id. 403 FEATURE_DISABLED when reading with friends is not turned on for the account.",
            },
          },
        )
        .post(
          "/runs/:subscriptionId",
          ({ body, currentUserId, params, store: { planGroupsService } }) =>
            planGroupsService.shareRun(
              requireCurrentUser(currentUserId),
              params.subscriptionId,
              body.today,
            ),
          {
            params: RunParams,
            body: TodayBody,
            response: { 200: GroupResponse, ...Refusals },
            detail: {
              tags: TAGS,
              summary: "Invite friends to a plan already running",
              description:
                "Turns the reader's own run into a shared plan with the same dates. 409 ALREADY_SHARED carries the group_id, 409 PLAN_OVER comes after the plan's last date, and 403 FEATURE_DISABLED when reading with friends is not turned on for the account.",
            },
          },
        )
        .post(
          "/invitations/:code/join",
          ({
            body,
            currentUserId,
            params,
            query,
            store: { planGroupsService },
          }) =>
            planGroupsService.join(
              requireCurrentUser(currentUserId),
              params.code,
              body.today,
              { onlyIfMember: body.only_if_member, lang: query.lang },
            ),
          {
            params: InvitationParams,
            query: LanguageQueryDto,
            body: JoinBody,
            response: {
              200: JoinResponse,
              ...ConflictResponse,
              ...Errors,
            },
            detail: {
              tags: TAGS,
              summary: "Join a shared plan",
              description:
                "Opens the plan on the shared dates, or moves the reader's own run of it there with its ticks. joined is false for someone already in it, and new_account is true for an account of less than a day. 404 INVITE_UNAVAILABLE, 409 GROUP_FULL, and 409 IN_ANOTHER_GROUP with that group_id. With only_if_member nobody is put in: 409 NOT_A_MEMBER for someone who is in no shared plan of it. No feature flag is needed.",
            },
          },
        )
        .get(
          "/:groupId",
          ({ currentUserId, params, query, store: { planGroupsService } }) =>
            planGroupsService.group(
              requireCurrentUser(currentUserId),
              params.groupId,
              query.today,
            ),
          {
            params: GroupParams,
            query: TodayQuery,
            response: { 200: GroupResponse, ...Errors },
            detail: {
              tags: TAGS,
              summary: "A shared plan and its people",
              description:
                "Only for the people in it: anyone else gets 404. invite_code comes to the host alone, while there is room and until the plan's last date.",
            },
          },
        )
        .get(
          "/:groupId/days/:day/comments",
          ({ currentUserId, params, store: { groupComments } }) =>
            groupComments.read(requireCurrentUser(currentUserId), {
              group_id: params.groupId,
              day_number: params.day,
            }),
          {
            params: DayParams,
            response: { 200: CommentsResponse, ...Errors },
            detail: {
              tags: TAGS,
              summary: "What people wrote on a day",
              description:
                "Oldest first, the 500 newest at most, for the people in it: anyone else gets 404, and so does everyone while comments are off for this shared plan. A status other than published is only on the caller's own comments.",
            },
          },
        )
        .post(
          "/:groupId/days/:day/comments",
          ({ body, currentUserId, params, store: { groupComments } }) =>
            groupComments.send(requireCurrentUser(currentUserId), body.text, {
              group_id: params.groupId,
              day_number: params.day,
            }),
          {
            params: DayParams,
            body: CommentBody,
            response: {
              200: CommentResponse,
              ...ForbiddenResponse,
              ...Errors,
            },
            detail: {
              tags: TAGS,
              summary: "Write a comment on a day",
              description:
                "Checked before anyone else sees it. status is published, or waiting when the check could not answer yet. 422 COMMENT_REFUSED or COMMENT_HELP, 403 TERMS_REQUIRED (details.version) or COMMENTING_STOPPED, 429 TOO_MANY, and 404 outside the shared plan, on a day it does not have, and while comments are off.",
            },
          },
        )
        .post(
          "/:groupId/leave",
          async ({
            body,
            currentUserId,
            params,
            store: { planGroupsService },
          }) => {
            await planGroupsService.leave(
              requireCurrentUser(currentUserId),
              params.groupId,
              body.delete_comments,
            );
            return DONE;
          },
          {
            params: GroupParams,
            body: LeaveBody,
            response: { 200: SuccessResponse, ...Errors },
            detail: {
              tags: TAGS,
              summary: "Leave a shared plan",
              description:
                "The caller keeps the plan with its dates and ticks, alone. Their comments stay for the others unless delete_comments is true. When the host leaves, the one who has been in it longest becomes the host, with a new link. The last one to leave erases it. With delete_comments it also deletes the comments of someone who had left before.",
            },
          },
        )
        .delete(
          "/:groupId/members/:userId",
          ({ currentUserId, params, query, store: { planGroupsService } }) =>
            planGroupsService.remove(
              requireCurrentUser(currentUserId),
              params.groupId,
              params.userId,
              query.today,
            ),
          {
            params: MemberParams,
            query: TodayQuery,
            response: { 200: GroupResponse, ...ForbiddenResponse, ...Errors },
            detail: {
              tags: TAGS,
              summary: "Remove a person from a shared plan",
              description:
                "Only for the host (403 NOT_THE_HOST). The person keeps the plan alone and cannot join this shared plan again.",
            },
          },
        )
        .post(
          "/removals/:groupId",
          async ({
            body,
            currentUserId,
            params,
            store: { planGroupsService },
          }) => {
            await planGroupsService.removalSeen(
              requireCurrentUser(currentUserId),
              params.groupId,
              body.delete_comments,
            );
            return DONE;
          },
          {
            params: GroupParams,
            body: LeaveBody,
            response: { 200: SuccessResponse, ...Errors },
            detail: {
              tags: TAGS,
              summary: "The message about being removed was shown",
              description:
                "For a run whose removed_from is set, which it clears. With delete_comments it deletes what the person wrote there, also when they had answered before. 404 for a second answer without it.",
            },
          },
        )
        .post(
          "/:groupId/invitation",
          ({ body, currentUserId, params, store: { planGroupsService } }) =>
            planGroupsService.replaceInvitation(
              requireCurrentUser(currentUserId),
              params.groupId,
              body.today,
            ),
          {
            params: GroupParams,
            body: TodayBody,
            response: { 200: GroupResponse, ...Refusals },
            detail: {
              tags: TAGS,
              summary: "Replace the invitation's link",
              description:
                "The earlier link stops working. Only for the host (403 NOT_THE_HOST), until the plan's last date (409 PLAN_OVER).",
            },
          },
        ),
    ),
  );

export type PlanGroupsPlugin = typeof plugin;

export default plugin;
