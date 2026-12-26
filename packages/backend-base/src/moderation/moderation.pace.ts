import { createRateLimit } from "../common/rate-limit.middleware";
import type { cache } from "../shared/shared.plugin";
import { Refusal } from "./moderation.errors";

export function paceOf(
  what: string,
  limits: { max: number; windowSeconds: number },
) {
  const limit = createRateLimit({
    ...limits,
    keyGenerator: ({ userId }) => `${what}:${userId}`,
  });
  return async (cache: cache, userId: string): Promise<void> => {
    try {
      await limit({ store: { cache }, set: {}, userId });
    } catch (error) {
      if ((error as { status?: unknown }).status === 429)
        throw new Refusal("TOO_MANY");
      throw error;
    }
  };
}
