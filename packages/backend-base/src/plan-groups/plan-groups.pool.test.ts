import { describe, expect, it } from "bun:test";
import { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import { ReadingPlansService } from "../reading-plans/services/reading-plans.service";
import { withPoolOf } from "../shared/pool.test-helpers";
import shared from "../shared/shared.plugin";
import { GroupAudience } from "./group-audience";
import { GroupComments } from "./group-comments.service";
import { PlanGroupsService } from "./plan-groups.service";
import {
  PLAN,
  begunDaysAgo,
  friend,
  startAlone,
  today,
  useSharedPlans,
} from "./plan-groups.test-helpers";

useSharedPlans();

describe("a shared plan with one connection to the database", () => {
  it("is started, shared, joined, moved, left and stopped without waiting for a second one", async () => {
    const [ana, bruno] = [await friend("Ana"), await friend("Bruno")];
    const alone = await startAlone(ana);
    const day = today();

    await withPoolOf(1, async (pool) => {
      const { cache } = shared.store;
      const flags = new FeatureFlagsService(pool, cache);
      const plans = new ReadingPlansService(pool, flags);
      const groups = new PlanGroupsService(
        pool,
        flags,
        plans,
        new GroupComments(pool, new GroupAudience(cache), {
          send: () => Promise.reject(new Error("nobody writes here")),
        }),
      );
      const { id } = await groups.shareRun(ana.id, alone, day);
      const { invite_code } = await groups.replaceInvitation(ana.id, id, day);
      const { run } = await groups.join(bruno.id, `${invite_code}`, day);
      await groups.remove(ana.id, id, bruno.id, day);
      await groups.removalSeen(bruno.id, id, true);
      await begunDaysAgo(id, 2);
      await plans.catchUp(ana.id, alone, day);
      await groups.leave(ana.id, id, true);
      await plans.stop(bruno.id, run.subscription_id, day);
      await groups.start(bruno.id, { slug: PLAN, start_date: day, today: day });
    });

    const { body } = await bruno.call("GET", `/reading-plans/me?today=${day}`);
    expect(body.active).toHaveLength(1);
  });
});
