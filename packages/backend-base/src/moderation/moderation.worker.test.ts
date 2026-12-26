import { afterEach, describe, expect, it } from "bun:test";
import { DelayedError } from "bullmq";
import { setCommentAudience } from "./comments/comment-audience";
import { pauseBefore } from "./moderation.queue";
import {
  answering,
  commentRow,
  conn,
  conversationOf,
  forgetPeople,
  recordedJobs,
  writer,
} from "./moderation.test-helpers";
import { type ModerationJob, runModerationJob } from "./moderation.worker";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

afterEach(async () => {
  setCommentAudience();
  await forgetPeople();
});

function job(name: ModerationJob["name"], id: string, agoMs = 0) {
  const delayedTo: number[] = [];
  const held: ModerationJob = {
    name,
    data: { id },
    timestamp: Date.now() - agoMs,
    moveToDelayed: async (at) => void delayedTo.push(at - Date.now()),
  };
  return { held, delayedTo };
}

async function waitingComment() {
  const ana = await writer();
  conversationOf(ana);
  const { id } = await conn()
    .insertInto("comments")
    .values({ author_id: ana.id, body: "words", state: "waiting" })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

describe("the moderation worker", () => {
  it("settles a waiting comment once the check answers", async () => {
    const id = await waitingComment();
    const { held, delayedTo } = job("check-comment", id);

    await runModerationJob(held, "token", {
      check: answering("publish").check,
      jobs: recordedJobs().jobs,
    });

    expect((await commentRow(id))?.state).toBe("published");
    expect(delayedTo).toEqual([]);
  });

  it.each([
    ["just sent", 0, 30 * SECOND],
    ["two minutes old", 2 * MINUTE, 2 * MINUTE],
    ["three hours old", 180 * MINUTE, 15 * MINUTE],
  ])(
    "tries one %s again later, with a growing pause and no error to report",
    async (_name, ago, pause) => {
      const id = await waitingComment();
      const { held, delayedTo } = job("check-comment", id, ago);

      const running = runModerationJob(held, "token", {
        check: answering("wait").check,
        jobs: recordedJobs().jobs,
      });

      await expect(running).rejects.toBeInstanceOf(DelayedError);
      expect(Math.abs(delayedTo[0] - pause)).toBeLessThan(2 * SECOND);
      expect((await commentRow(id))?.state).toBe("waiting");
    },
  );

  it("waits longer before each retry of a job that fails, up to 15 minutes", () => {
    expect([1, 2, 3, 4, 5, 6, 40].map(pauseBefore)).toEqual([
      30 * SECOND,
      MINUTE,
      2 * MINUTE,
      4 * MINUTE,
      8 * MINUTE,
      15 * MINUTE,
      15 * MINUTE,
    ]);
  });
});
