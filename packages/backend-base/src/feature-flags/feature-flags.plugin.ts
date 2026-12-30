import { Elysia, t } from "elysia";
import { adminGuard } from "../auth/admin.utils";
import { authDerive, authGuard } from "../auth/auth.utils";
import { createErrorHandler } from "../common/error-handler";
import {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
} from "../common/errors";
import {
  ConflictResponse,
  ForbiddenResponse,
  GuardedUnauthorizedResponse,
  NotFoundResponse,
  StandardErrorResponses,
  SuccessResponse,
} from "../common/response-schemas";
import shared, { reportBackgroundError } from "../shared/shared.plugin";
import { workerRole } from "../shared/worker-role";
import {
  FeatureFlagsService,
  syncDeclaredFlags,
} from "./feature-flags.service";

const TAGS = ["Feature Flags"];
const ADMIN_TAGS = ["Admin Feature Flags"];

const signedIn = (currentUserId: string | null) => {
  if (!currentUserId) throw new UnauthorizedError("Authentication required");
  return currentUserId;
};

const FlagsResponse = t.Object({}, { additionalProperties: t.Boolean() });

const KeyParams = t.Object({
  key: t.String({ pattern: "^[a-z0-9-]{1,64}$" }),
});

const AdminFlag = t.Object({
  key: t.String(),
  description: t.String(),
  enabled: t.Boolean(),
  rollout: t.Number(),
  declared: t.Boolean(),
  pinned_on: t.Number(),
  pinned_off: t.Number(),
  updated_by_email: t.Union([t.String(), t.Null()]),
  updated_at: t.String(),
});

const AdminPin = t.Object({
  user_id: t.String(),
  email: t.String(),
  enabled: t.Boolean(),
  created_by_email: t.Union([t.String(), t.Null()]),
  created_at: t.String(),
});

const UpdateBody = t.Object({
  enabled: t.Optional(t.Boolean()),
  rollout: t.Optional(t.Integer({ minimum: 0, maximum: 100 })),
  description: t.Optional(t.String({ maxLength: 500 })),
});

const PinBody = t.Object({
  email: t.String({
    minLength: 3,
    maxLength: 320,
    pattern: "^[^\\u0000]+$",
  }),
  enabled: t.Boolean(),
});

const UnknownFlag = new NotFoundError("No feature flag has that name");

const plugin = new Elysia()
  .use(shared)
  .onError(createErrorHandler("feature-flags plugin"))
  .state((state) => ({
    ...state,
    featureFlagsService: new FeatureFlagsService(state.db, state.cache),
  }))
  .onStart(({ store: { featureFlagsService } }) => {
    syncDeclaredFlags(featureFlagsService, workerRole()).catch((error) => {
      reportBackgroundError(error, {
        source: "startup",
        step: "feature flags",
      });
    });
  })
  .get(
    "/features/public",
    ({ store: { featureFlagsService } }) => featureFlagsService.forEveryone(),
    {
      response: { 200: FlagsResponse, ...StandardErrorResponses },
      detail: {
        tags: TAGS,
        summary: "Feature flags for a signed-out reader",
        description:
          "Whether each declared feature flag is on for everyone. A flag on only for a share of accounts, or only for pinned accounts, is off here. A flag the server cannot read is off.",
      },
    },
  )
  .guard(authGuard, (app) =>
    app
      .resolve({ as: "scoped" }, authDerive)
      .get(
        "/features",
        ({ currentUserId, store: { featureFlagsService } }) =>
          featureFlagsService.forUser(signedIn(currentUserId)),
        {
          response: {
            200: FlagsResponse,
            ...GuardedUnauthorizedResponse,
            ...StandardErrorResponses,
          },
          detail: {
            tags: TAGS,
            summary: "Feature flags for the signed-in account",
            description:
              "Whether each declared feature flag is on for this account. A flag the server cannot read is off.",
          },
        },
      ),
  )
  .guard(authGuard, (app) =>
    app
      .resolve({ as: "scoped" }, authDerive)
      .guard(adminGuard)
      .group("/admin/features", (app) =>
        app
          .get(
            "",
            ({ store: { featureFlagsService } }) => featureFlagsService.list(),
            {
              response: {
                200: t.Array(AdminFlag),
                ...GuardedUnauthorizedResponse,
                ...ForbiddenResponse,
                ...StandardErrorResponses,
              },
              detail: { tags: ADMIN_TAGS, summary: "List feature flags" },
            },
          )
          .put(
            "/:key",
            async ({
              params,
              body,
              currentUserId,
              store: { featureFlagsService },
            }) => {
              if (
                !(await featureFlagsService.update(
                  params.key,
                  body,
                  signedIn(currentUserId),
                ))
              )
                throw UnknownFlag;
              return { success: true };
            },
            {
              params: KeyParams,
              body: UpdateBody,
              response: {
                200: SuccessResponse,
                ...GuardedUnauthorizedResponse,
                ...ForbiddenResponse,
                ...NotFoundResponse,
                ...StandardErrorResponses,
              },
              detail: {
                tags: ADMIN_TAGS,
                summary: "Change a feature flag",
                description:
                  "Switch, rollout (0 to 100) and description. Flags cannot be created here: the code declares them.",
              },
            },
          )
          .delete(
            "/:key",
            async ({
              params,
              currentUserId,
              store: { featureFlagsService },
            }) => {
              const result = await featureFlagsService.remove(
                params.key,
                signedIn(currentUserId),
              );
              if (result === "declared")
                throw new ConflictError(
                  "This flag is still in use: the code declares it",
                );
              if (result === "unknown-flag") throw UnknownFlag;
              return { success: true };
            },
            {
              params: KeyParams,
              response: {
                200: SuccessResponse,
                ...GuardedUnauthorizedResponse,
                ...ForbiddenResponse,
                ...NotFoundResponse,
                ...ConflictResponse,
                ...StandardErrorResponses,
              },
              detail: {
                tags: ADMIN_TAGS,
                summary: "Delete a flag the code no longer declares",
              },
            },
          )
          .get(
            "/:key/overrides",
            ({ params, store: { featureFlagsService } }) =>
              featureFlagsService.pins(params.key),
            {
              params: KeyParams,
              response: {
                200: t.Array(AdminPin),
                ...GuardedUnauthorizedResponse,
                ...ForbiddenResponse,
                ...StandardErrorResponses,
              },
              detail: {
                tags: ADMIN_TAGS,
                summary: "Accounts pinned on a flag",
              },
            },
          )
          .put(
            "/:key/overrides",
            async ({
              params,
              body,
              currentUserId,
              store: { featureFlagsService },
            }) => {
              const result = await featureFlagsService.pin(
                params.key,
                body.email,
                body.enabled,
                signedIn(currentUserId),
              );
              if (result === "unknown-flag") throw UnknownFlag;
              if (result === "unknown-email")
                throw new NotFoundError("No account has that email");
              if (result === "ambiguous-email")
                throw new ConflictError(
                  "More than one account matches that email",
                );
              return { success: true };
            },
            {
              params: KeyParams,
              body: PinBody,
              response: {
                200: SuccessResponse,
                ...GuardedUnauthorizedResponse,
                ...ForbiddenResponse,
                ...NotFoundResponse,
                ...StandardErrorResponses,
              },
              detail: {
                tags: ADMIN_TAGS,
                summary: "Pin an account on or off by email",
                description:
                  "Replaces an earlier pin of the same account. The email matches ignoring letter case and surrounding spaces.",
              },
            },
          )
          .delete(
            "/:key/overrides/:userId",
            async ({
              params,
              currentUserId,
              store: { featureFlagsService },
            }) => {
              await featureFlagsService.unpin(
                params.key,
                params.userId,
                signedIn(currentUserId),
              );
              return { success: true };
            },
            {
              params: t.Object({
                key: t.String(),
                userId: t.String({ format: "uuid" }),
              }),
              response: {
                200: SuccessResponse,
                ...GuardedUnauthorizedResponse,
                ...ForbiddenResponse,
                ...StandardErrorResponses,
              },
              detail: { tags: ADMIN_TAGS, summary: "Unpin an account" },
            },
          ),
      ),
  );

export default plugin;
