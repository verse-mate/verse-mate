import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { DelayedError } from "bullmq";
import shared from "../shared/shared.plugin";
import { setCommentAudience } from "./comments/comment-audience";
import { moderationJobs } from "./moderation.jobs";
import { moderationQueue, pauseBefore } from "./moderation.queue";
import {
  answering,
  commentRow,
  conn,
  conversationOf,
  forgetPeople,
  itemsAbout,
  published,
  recordedJobs,
  somewhere,
  writer,
} from "./moderation.test-helpers";
import {
  type ModerationJob,
  registerModerationUpkeep,
  runModerationJob,
} from "./moderation.worker";
import { ReportsService } from "./reports/reports.service";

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
    updateData: async (data) => {
      held.data = data;
    },
  };
  return { held, delayedTo };
}

async function waitingComment() {
  const ana = await writer();
  conversationOf(ana);
  const { id } = await conn()
    .insertInto("comments")
    .values({
      ...(await somewhere()),
      author_id: ana.id,
      body: "words",
      state: "waiting",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

async function reportedComment(reason: "insult" | "worried" = "insult") {
  const [ana, bruno] = [await writer(), await writer()];
  conversationOf(ana, bruno);
  const comment = await published(bruno);
  const { db, cache } = shared.store;
  const { jobs, queued } = recordedJobs();
  const service = new ReportsService(db, cache, { jobs });
  await service.reportComment(ana.id, comment, { reason });
  const [{ id }] = await itemsAbout(bruno.id);
  expect(queued).toEqual([["checkReport", id]]);
  return { id, comment, bruno };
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

  it("checks a reported comment again, and hides what breaks the rules", async () => {
    const { id, comment } = await reportedComment();
    const { jobs, queued } = recordedJobs();

    await runModerationJob(job("check-report", id).held, "token", {
      check: answering("refuse").check,
      jobs,
    });

    expect((await commentRow(comment))?.state).toBe("removed");
    expect(queued).toEqual([["tellTeam", id]]);
  });

  it.each([
    ["ordinary", "refuse" as const, 1],
    ["urgent", "help" as const, 2],
  ])(
    "asks again about a reported comment nobody could check, and tells the team once more only of what is urgent: %s",
    async (_name, answer, notices) => {
      const { id, bruno } = await reportedComment();
      const { jobs, queued } = recordedJobs();
      const { check } = answering("wait", "wait", answer);
      const { held, delayedTo } = job("check-report", id, 2 * MINUTE);
      const run = () => runModerationJob(held, "token", { check, jobs });

      await expect(run()).rejects.toBeInstanceOf(DelayedError);
      await expect(run()).rejects.toBeInstanceOf(DelayedError);
      expect(Math.abs(delayedTo[1] - 2 * MINUTE)).toBeLessThan(2 * SECOND);
      expect(queued).toEqual([["tellTeam", id]]);

      await run();
      expect(queued.length).toBe(notices);
      expect(await itemsAbout(bruno.id)).toMatchObject([{ language: "en" }]);
    },
  );

  it("stops asking about a reported comment after a day", async () => {
    const { id } = await reportedComment();
    await conn()
      .updateTable("moderation_items")
      .set({ opened_at: new Date(Date.now() - 24 * 60 * MINUTE) })
      .where("id", "=", id)
      .execute();
    const { held, delayedTo } = job("check-report", id);

    await runModerationJob(held, "token", {
      check: answering("wait").check,
      jobs: recordedJobs().jobs,
    });

    expect(delayedTo).toEqual([]);
  });

  it("runs the regular upkeep", async () => {
    const id = await waitingComment();
    const { jobs, queued } = recordedJobs();

    await runModerationJob({ ...job("upkeep", "").held, data: {} }, "token", {
      jobs,
    });

    expect(queued).toContainEqual(["checkAgain", id]);
  });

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

describe("a job for later", () => {
  it("is named for its work and its item, so that it is never queued twice", async () => {
    const add = spyOn(moderationQueue, "add").mockImplementation(
      async () => ({}) as never,
    );
    try {
      await moderationJobs.checkAgain("a-comment");
      await moderationJobs.checkReport("an-item");
      await moderationJobs.tellTeam("an-item");

      expect(
        add.mock.calls.map(([name, data, options]) => [
          name,
          data,
          options?.jobId,
        ]),
      ).toEqual([
        ["check-comment", { id: "a-comment" }, "check-comment-a-comment"],
        ["check-report", { id: "an-item" }, "check-report-an-item"],
        ["notice", { id: "an-item" }, "notice-an-item"],
      ]);
    } finally {
      add.mockRestore();
    }
  });

  it("that cannot be queued does not undo the report", async () => {
    const add = spyOn(moderationQueue, "add").mockRejectedValue(
      new Error("no queue"),
    );
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const [ana, bruno] = [await writer(), await writer()];
      conversationOf(ana, bruno);
      const { db, cache } = shared.store;

      await new ReportsService(db, cache).reportComment(
        ana.id,
        await published(bruno),
        { reason: "insult" },
      );

      expect((await itemsAbout(bruno.id)).length).toBe(1);
      expect(error.mock.calls[0][0]).toBe("MODERATION_JOB_NOT_QUEUED");
    } finally {
      add.mockRestore();
      error.mockRestore();
    }
  });

  it("warns at the start when nobody would be told of what waits", async () => {
    const add = spyOn(moderationQueue, "add").mockImplementation(
      async () => ({}) as never,
    );
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const channel = process.env.SLACK_MODERATION_CHANNEL_ID;
    try {
      process.env.SLACK_MODERATION_CHANNEL_ID = "C-MODERATION";
      await registerModerationUpkeep();
      expect(warn).not.toHaveBeenCalled();

      process.env.SLACK_MODERATION_CHANNEL_ID = "";
      await registerModerationUpkeep();
      expect(String(warn.mock.calls[0][0])).toContain(
        "SLACK_MODERATION_CHANNEL_ID is not set",
      );
      expect(add).toHaveBeenCalledTimes(2);
    } finally {
      add.mockRestore();
      warn.mockRestore();
      if (channel === undefined)
        Reflect.deleteProperty(process.env, "SLACK_MODERATION_CHANNEL_ID");
      else process.env.SLACK_MODERATION_CHANNEL_ID = channel;
    }
  });
});
