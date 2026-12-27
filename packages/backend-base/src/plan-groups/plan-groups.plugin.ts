import { Elysia } from "elysia";
import { authDerive, authGuard, requireCurrentUser } from "../auth/auth.utils";
import { createErrorHandler } from "../common/error-handler";
import {
  ConflictResponse,
  ForbiddenResponse,
  GuardedUnauthorizedResponse,
  NotFoundResponse,
  StandardErrorResponses,
} from "../common/response-schemas";
import { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import { ReadingPlansService } from "../reading-plans/services/reading-plans.service";
import shared from "../shared/shared.plugin";
import {
  GroupParams,
  GroupResponse,
  RunParams,
  StartWithFriendsBody,
  StartWithFriendsResponse,
  TodayBody,
  TodayQuery,
} from "./plan-groups.schemas";
import { PlanGroupsService } from "./plan-groups.service";

const TAGS = ["Plan Groups"];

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
    return {
      ...state,
      planGroupsService: new PlanGroupsService(
        state.db,
        flags,
        new ReadingPlansService(state.db, flags),
      ),
    };
  })
  .guard(authGuard, (app) =>
    app.resolve({ as: "scoped" }, authDerive).group("/plan-groups", (app) =>
      app
        .post(
          "",
          ({ body, currentUserId, store: { planGroupsService } }) =>
            planGroupsService.start(requireCurrentUser(currentUserId), body),
          {
            body: StartWithFriendsBody,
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
