import { describe, expect, it } from "bun:test";
import { AuthService } from "../auth/auth.service";
import { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import { CommentsService } from "../moderation/comments/comments.service";
import { WaitingComments } from "../moderation/comments/waiting-comments";
import {
  PASSWORD,
  answering,
  commentsBy,
  recordedJobs,
} from "../moderation/moderation.test-helpers";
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
  groupOf,
  startAlone,
  today,
  together,
  useSharedPlans,
} from "./plan-groups.test-helpers";

useSharedPlans();

const { cache, notification } = shared.store;

describe("a shared plan with one connection to the database", () => {
  it("is started, shared, joined, read, moved, left and stopped without waiting for a second one", async () => {
    const [ana, bruno] = [await friend("Ana"), await friend("Bruno")];
    const alone = await startAlone(ana);
    const day = today();

    await withPoolOf(1, async (pool) => {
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
      const [{ day_number, segments }] = (await plans.plan(PLAN)).days;
      for (const { position } of segments) {
        const read = { day_number, position, completed: true };
        await plans.setSegment(ana.id, alone, read, day);
      }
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

  it("is written in, checked again later and left by an account that is deleted", async () => {
    const { group, ana, others } = await together("Bruno");
    const [{ reader: bruno }] = others;
    const place = { group_id: group.id, day_number: 1 };
    const { jobs, queued } = recordedJobs();

    await withPoolOf(1, async (pool) => {
      const say = (text: string, answer: "publish" | "wait") =>
        new CommentsService(pool, cache, { ...answering(answer), jobs }).send(
          bruno.id,
          text,
          place,
        );
      await say("At once", "publish");
      const { id } = await say("Later", "wait");
      await new WaitingComments(pool, {
        ...answering("publish"),
        jobs,
      }).checkAgain(id);
      expect(queued).toEqual([["checkAgain", id]]);
      expect((await commentsBy(bruno.id)).map(({ state }) => state)).toEqual([
        "published",
        "published",
      ]);
      await new AuthService(pool, cache, notification).deleteAccount(
        bruno.id,
        PASSWORD,
      );
    });

    const { body } = await groupOf(ana.reader, group.id);
    expect(body.people).toHaveLength(1);
    expect(await commentsBy(bruno.id)).toEqual([]);
  });
});
