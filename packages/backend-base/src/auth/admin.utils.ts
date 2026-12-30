import cacheConstants from "../shared/cache.constants";
import type { JWT, cache, db } from "../shared/shared.plugin";
import { guardRefusal } from "./auth.utils";

export const adminGuard = {
  transform: async ({
    bearer,
    jwt,
    store: { cache, db },
  }: {
    bearer: string | undefined;
    jwt: JWT;
    store: {
      cache: cache;
      db: db;
    };
  }) => {
    // First check if user is authenticated
    const validBearer = await jwt.verify(bearer);
    if (!validBearer || !validBearer.sub) {
      throw guardRefusal(401, "Invalid bearer token");
    }

    const allTokens = await cache.get<string[]>(
      cacheConstants.accessToken(validBearer.sub),
    );
    if (!allTokens?.includes(bearer ?? "")) {
      throw guardRefusal(401, "Bearer token not in redis");
    }

    // Check if user is admin
    const user = await db
      .getOrCreateConnection()
      .selectFrom("user")
      .where("id", "=", validBearer.sub)
      .select("is_admin")
      .executeTakeFirst();

    if (!user?.is_admin) {
      throw guardRefusal(403, "Admin access required");
    }
  },
};
