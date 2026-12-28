import { Elysia } from "elysia";

import { authDerive, authGuard } from "../auth/auth.utils";
import { createErrorHandler } from "../common/error-handler";
import { UnauthorizedError } from "../common/errors";
import { createRateLimit } from "../common/rate-limit.middleware";
import {
  GuardedUnauthorizedResponse,
  StandardErrorResponses,
} from "../common/response-schemas";
import shared from "../shared/shared.plugin";
import { MemorizeRepository } from "./memorize.repository";
import {
  MemorizeListSchema,
  SyncMemorizeResponseSchema,
  SyncMemorizeSchema,
} from "./memorize.schema";

const TAGS = ["Memorize"];

const syncRateLimit = createRateLimit({
  windowSeconds: 60,
  max: 20,
  keyGenerator: (context) =>
    `memorize-sync:${context.currentUserId ?? "signed-out"}`,
  message: "Too many memorize updates, please try again in a minute",
});

const signedIn = (currentUserId: string | null) => {
  if (!currentUserId) throw new UnauthorizedError("Authentication required");
  return currentUserId;
};

/**
 * The verses an account is memorizing, kept with the account so every device
 * shows the same list and progress. Devices save changes locally first and
 * send them here; the newer change to a verse wins.
 */
const plugin = new Elysia()
  .use(shared)
  .onError(createErrorHandler("memorize plugin"))
  .state((state) => ({
    ...state,
    memorize: new MemorizeRepository(state.db),
  }))
  .guard(authGuard, (app) =>
    app.resolve({ as: "scoped" }, authDerive).group("/memorize", (app) =>
      app
        .get(
          "",
          async ({ currentUserId, store: { memorize } }) => ({
            verses: await memorize.list(signedIn(currentUserId)),
          }),
          {
            detail: {
              tags: TAGS,
              summary: "The account's memorize list",
              description:
                "Every verse the signed-in account is memorizing and its progress, with verses removed in the last 180 days (deleted_at set) so a device can drop them too.",
            },
            response: {
              200: MemorizeListSchema,
              ...StandardErrorResponses,
              ...GuardedUnauthorizedResponse,
            },
          },
        )
        .post(
          "/sync",
          async ({ currentUserId, body, store: { memorize } }) =>
            memorize.sync(
              signedIn(currentUserId),
              body.verses,
              body.device_time,
            ),
          {
            detail: {
              tags: TAGS,
              summary: "Save memorize changes",
              description:
                "Saves verses changed on a device, then answers with the whole list. For each verse the change with the newer updated_at wins; an older one is ignored. A passage the account already has under another id is merged into it (renamed). Verses that can't be saved come back in rejected and the rest is saved.",
            },
            beforeHandle: syncRateLimit,
            body: SyncMemorizeSchema,
            response: {
              200: SyncMemorizeResponseSchema,
              ...StandardErrorResponses,
              ...GuardedUnauthorizedResponse,
            },
          },
        ),
    ),
  );

export default plugin;
