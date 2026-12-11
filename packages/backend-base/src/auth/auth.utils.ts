import { status } from "elysia";

import { ForbiddenError, UnauthorizedError } from "../common/errors";
import cacheConstants from "../shared/cache.constants";
import type { JWT, cache } from "../shared/shared.plugin";

export const guardRefusal = (code: 401 | 403, message: string) =>
  status(code, { name: "Error", message });

export const authGuard = {
  transform: async ({
    bearer,
    jwt,
    store: { cache },
  }: {
    bearer: string | undefined;
    jwt: JWT;
    store: {
      cache: cache;
    };
  }) => {
    const validBearer = await jwt.verify(bearer);

    if (!validBearer || !validBearer.sub) {
      throw guardRefusal(401, "Invalid bearer token");
    }

    const allTokens = await cache.get<string[]>(
      cacheConstants.accessToken(validBearer.sub),
    );
    const validToken = allTokens?.includes(bearer ?? "");
    if (!validToken) {
      throw guardRefusal(401, "Bearer token not in redis");
    }
  },
};

/**
 * Add currentUserId to context
 */
export const authDerive = async ({
  jwt,
  bearer: token,
  store: { cache },
}: {
  bearer: string | undefined;
  jwt: JWT;
  store: {
    cache: cache;
  };
}): Promise<{ currentUserId: string | null }> => {
  if (!token) {
    return { currentUserId: null };
  }

  const validBearer = await jwt.verify(token);

  if (!validBearer || !validBearer.sub) {
    return { currentUserId: null };
  }

  // Security (audit #5): a valid signature is not enough — the token must still
  // be in the user's Redis session list, or logout / password-reset would not
  // actually revoke it on authDerive-only routes (coach, support, bible, …).
  // Every issued token is stored there via loginUser, so this rejects only
  // revoked/expired-from-Redis tokens, matching authGuard's guarantee.
  const allTokens = await cache.get<string[]>(
    cacheConstants.accessToken(validBearer.sub),
  );
  if (!allTokens?.includes(token)) {
    return { currentUserId: null };
  }

  return {
    currentUserId: validBearer.sub,
  };
};

export const sessionChecks = new WeakSet<object>();

export const requireSession = (message = "Authentication required") => {
  const check = ({ currentUserId }: { currentUserId: string | null }) => {
    if (!currentUserId)
      throw status(401, new UnauthorizedError(message).toResponse());
  };
  sessionChecks.add(check);
  return check;
};

export const requireCurrentUser = (
  currentUserId: string | null,
  claimedUserId?: string,
): string => {
  if (!currentUserId) {
    throw new UnauthorizedError("Authentication required");
  }
  if (
    claimedUserId !== undefined &&
    claimedUserId.toLowerCase() !== currentUserId.toLowerCase()
  ) {
    throw new ForbiddenError("You can only access your own data");
  }
  return currentUserId;
};
