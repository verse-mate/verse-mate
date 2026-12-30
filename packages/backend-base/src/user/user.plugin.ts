import { Elysia, t } from "elysia";

import { adminGuard } from "../auth/admin.utils";
import { authDerive, authGuard } from "../auth/auth.utils";
import { createErrorHandler } from "../common/error-handler";
import {
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "../common/errors";
import { createRateLimit } from "../common/rate-limit.middleware";
import {
  BooleanResponse,
  GuardedUnauthorizedResponse,
  NotFoundResponse,
  StandardErrorResponses,
} from "../common/response-schemas";
import shared from "../shared/shared.plugin";
import type { User } from "./entities/user.entity";
import { BadgeActivityRepository } from "./repository/badge-activity.repository";
import {
  BadgeActivitySchema,
  RecordBadgeActivityResponseSchema,
  RecordBadgeActivitySchema,
} from "./schemas/badge-activity.schema";
import {
  RecentlyViewedBooksSchema,
  SyncRecentlyViewedBooksRequestSchema,
} from "./schemas/recently-viewed-books.schema";
import { UserSchema, UsersArraySchema } from "./schemas/user-response.schema";
import { UserService } from "./user.service";

const badgeActivityRateLimit = createRateLimit({
  windowSeconds: 60,
  max: 60,
  keyGenerator: (context) =>
    `badge-activity:${context.currentUserId ?? "signed-out"}`,
  message: "Too many badge activity updates, please try again in a minute",
});

const plugin = new Elysia()
  .use(shared)
  .onError(createErrorHandler("user plugin"))
  .state((state) => ({
    ...state,
    userService: new UserService(state.db),
    badgeActivity: new BadgeActivityRepository(state.db),
  }))
  .guard(authGuard, (app) => {
    return app.resolve({ as: "scoped" }, authDerive).group("/user", (app) => {
      return app
        .guard(adminGuard, (app) =>
          app.get(
            "",
            async ({ store: { userService } }) => {
              return await userService.findAll();
            },
            {
              detail: {
                summary: "Get all users",
                description: "Retrieve a list of all registered users",
                tags: ["User"],
              },
              response: {
                200: UsersArraySchema,
                ...StandardErrorResponses,
              },
            },
          ),
        )
        .get(
          "/me",
          async ({ currentUserId, store: { userService } }): Promise<User> => {
            if (!currentUserId) {
              throw new UnauthorizedError("Authentication required");
            }

            try {
              return await userService.findOne(currentUserId);
            } catch {
              throw new NotFoundError("User not found");
            }
          },
          {
            response: {
              200: UserSchema,
              ...StandardErrorResponses,
              ...GuardedUnauthorizedResponse,
              ...NotFoundResponse,
            },
          },
        )
        .post(
          "/update",
          async ({ currentUserId, body, store: { db } }) => {
            if (!currentUserId) {
              throw new UnauthorizedError("Authentication required");
            }

            if (!body.firstName?.trim() || !body.lastName?.trim()) {
              throw new ValidationError(
                "First name and last name are required",
                {
                  fields: {
                    firstName: !body.firstName?.trim()
                      ? "First name cannot be empty"
                      : undefined,
                    lastName: !body.lastName?.trim()
                      ? "Last name cannot be empty"
                      : undefined,
                  },
                },
              );
            }

            const result = await db
              .getOrCreateConnection()
              .updateTable("user")
              .set({
                firstName: body.firstName,
                lastName: body.lastName,
              })
              .where("id", "=", currentUserId)
              .executeTakeFirst();

            if (!result || result.numUpdatedRows === BigInt(0)) {
              throw new NotFoundError("User not found or update failed");
            }

            return true;
          },
          {
            detail: {
              summary: "Update current user",
              description:
                "Update the authenticated user's profile information",
              tags: ["User"],
            },
            body: t.Object({
              firstName: t.String({
                minLength: 1,
                maxLength: 100,
                description: "User's first name",
              }),
              lastName: t.String({
                minLength: 1,
                maxLength: 100,
                description: "User's last name",
              }),
            }),
            response: {
              200: BooleanResponse,
              ...StandardErrorResponses,
            },
          },
        )
        .post(
          "/preferred-bible-version",
          async ({ currentUserId, body, store: { db } }) => {
            if (!currentUserId) {
              throw new UnauthorizedError("Authentication required");
            }

            const result = await db
              .getOrCreateConnection()
              .updateTable("user")
              .set({ preferred_bible_version: body.version })
              .where("id", "=", currentUserId)
              .executeTakeFirst();

            if (!result || result.numUpdatedRows === BigInt(0)) {
              throw new NotFoundError("User not found or update failed");
            }

            return true;
          },
          {
            detail: {
              summary: "Set preferred Bible version",
              description:
                "Persists the user's preferred Bible version — the source of truth the daily verse-of-the-day notification renders in (GH-281).",
              tags: ["User"],
            },
            body: t.Object({
              version: t.String({ minLength: 1, maxLength: 50 }),
            }),
            response: {
              200: BooleanResponse,
              ...StandardErrorResponses,
            },
          },
        )
        .get(
          "/badge-activity",
          async ({ currentUserId, store: { badgeActivity } }) => {
            if (!currentUserId) {
              throw new UnauthorizedError("Authentication required");
            }
            return await badgeActivity.activity(currentUserId);
          },
          {
            detail: {
              summary: "Get badge activity",
              description:
                "Every chapter the signed-in account has read to the end or listened to the end, and every Strong's word it has looked up",
              tags: ["User"],
            },
            response: {
              200: BadgeActivitySchema,
              ...StandardErrorResponses,
              ...GuardedUnauthorizedResponse,
            },
          },
        )
        .post(
          "/badge-activity",
          async ({ currentUserId, body, store: { badgeActivity } }) => {
            if (!currentUserId) {
              throw new UnauthorizedError("Authentication required");
            }
            return await badgeActivity.record(currentUserId, body);
          },
          {
            detail: {
              summary: "Record badge activity",
              description:
                "Adds chapters read or heard to the end and Strong's words looked up to the signed-in account. Each counts once; sending one again changes nothing. Items that are not a Bible chapter or a Strong's number come back in rejected and the rest is saved.",
              tags: ["User"],
            },
            beforeHandle: badgeActivityRateLimit,
            body: RecordBadgeActivitySchema,
            response: {
              200: RecordBadgeActivityResponseSchema,
              ...StandardErrorResponses,
              ...GuardedUnauthorizedResponse,
            },
          },
        )
        .get(
          "/recently-viewed-books",
          async ({ currentUserId, store: { userService } }) => {
            if (!currentUserId) {
              throw new UnauthorizedError("Authentication required");
            }

            const bookIds =
              await userService.getRecentlyViewedBooks(currentUserId);
            return { bookIds };
          },
          {
            detail: {
              summary: "Get recently viewed books",
              description:
                "Retrieve the list of recently viewed books for the authenticated user",
              tags: ["User"],
            },
            response: {
              200: RecentlyViewedBooksSchema,
              ...StandardErrorResponses,
            },
          },
        )
        .post(
          "/recently-viewed-books/sync",
          async ({ currentUserId, body, store: { userService } }) => {
            if (!currentUserId) {
              throw new UnauthorizedError("Authentication required");
            }

            const bookIds = await userService.syncRecentlyViewedBooks(
              currentUserId,
              body.books,
            );
            return { bookIds };
          },
          {
            detail: {
              summary: "Sync recently viewed books",
              description:
                "Sync recently viewed books from localStorage with the database",
              tags: ["User"],
            },
            body: SyncRecentlyViewedBooksRequestSchema,
            response: {
              200: RecentlyViewedBooksSchema,
              ...StandardErrorResponses,
              ...GuardedUnauthorizedResponse,
            },
          },
        );
    });
  });

export type UserPlugin = typeof plugin;

export default plugin;
