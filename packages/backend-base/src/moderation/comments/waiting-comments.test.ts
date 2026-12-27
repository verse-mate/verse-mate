import { afterEach, describe, expect, it } from "bun:test";
import shared from "../../shared/shared.plugin";
import type { CheckResult } from "../check/comment-check";
import {
  answering,
  commentRow,
  conn,
  conversationOf,
  forgetPeople,
  itemsAbout,
  recordedJobs,
  somewhere,
  stop,
  writer,
} from "../moderation.test-helpers";
import { setCommentAudience } from "./comment-audience";
import { visibleTo } from "./comment-visibility";
import { CommentsService } from "./comments.service";
import { WaitingComments } from "./waiting-comments";

const HOUR = 60 * 60 * 1000;

afterEach(async () => {
  setCommentAudience();
  await forgetPeople();
});

const { db, cache } = shared.store;

function waiting(...results: (CheckResult | CheckResult["outcome"])[]) {
  const { check, read } = answering(...results);
  const { jobs, queued } = recordedJobs();
  return { read, queued, waiting: new WaitingComments(db, { check, jobs }) };
}

async function held(authorId: string, body = "words", agoMs = 0) {
  const { id } = await conn()
    .insertInto("comments")
    .values({
      ...(await somewhere()),
      author_id: authorId,
      body,
      state: "waiting",
      created_at: new Date(Date.now() - agoMs),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

const seenBy = async (viewerId: string, id: string) =>
  (await conn()
    .selectFrom("comments")
    .select("state")
    .where("id", "=", id)
    .where(visibleTo(viewerId))
    .executeTakeFirst()) ?? null;

describe("a comment the check could not answer", () => {
  it("is published when the check is back, dated at that moment", async () => {
    const [ana, bruno] = [await writer(), await writer()];
    const { announced } = conversationOf(ana, bruno);
    const id = await held(ana.id, "words", HOUR);
    const { waiting: comments, queued } = waiting("wait", "publish");

    expect(await comments.checkAgain(id)).toBe("still waiting");
    expect(await seenBy(bruno.id, id)).toBeNull();
    expect(announced).toEqual([]);

    const before = Date.now();
    expect(await comments.checkAgain(id)).toBe("settled");

    expect(await seenBy(bruno.id, id)).toEqual({ state: "published" });
    const row = await commentRow(id);
    expect(row?.published_at?.getTime()).toBeGreaterThanOrEqual(before);
    expect(queued).toEqual([]);
    expect(announced).toEqual([id]);
  });

  it("ends as not sent after a day, without another reading", async () => {
    const ana = await writer();
    conversationOf(ana);
    const id = await held(ana.id, "words", 24 * HOUR);
    const { waiting: comments, read } = waiting("publish");

    expect(await comments.checkAgain(id)).toBe("settled");

    expect(await seenBy(ana.id, id)).toEqual({ state: "unsent" });
    expect(read).toEqual([]);
  });

  it("is never published once its writer was stopped or left the conversation", async () => {
    const [stopped, gone] = [await writer(), await writer()];
    const { announced, leave } = conversationOf(stopped, gone);
    const ids = [await held(stopped.id), await held(gone.id)];
    await stop(stopped.id);
    leave(gone);
    const { waiting: comments, read } = waiting("publish");

    for (const id of ids) {
      expect(await comments.checkAgain(id)).toBe("settled");
      expect(await commentRow(id)).toMatchObject({
        state: "unsent",
        published_at: null,
      });
    }
    expect(read).toEqual([]);
    expect(announced).toEqual([]);
  });

  it.each([
    ["was stopped", "unsent"],
    ["left", "unsent"],
    ["deleted it", "gone"],
    ["had it settled already", "refused"],
  ])(
    "is not published by an answer that arrives after its writer %s",
    async (what, state) => {
      const ana = await writer();
      const { leave } = conversationOf(ana);
      const id = await held(ana.id);
      const meanwhile = async () => {
        if (what === "was stopped") await stop(ana.id);
        if (what === "left") leave(ana);
        if (what === "deleted it")
          await conn().deleteFrom("comments").where("id", "=", id).execute();
        if (what === "had it settled already")
          await conn()
            .updateTable("comments")
            .set({ state: "refused" })
            .where("id", "=", id)
            .execute();
      };
      const comments = new WaitingComments(db, {
        jobs: recordedJobs().jobs,
        check: {
          read: async () => {
            await meanwhile();
            return { outcome: "publish", language: "en" };
          },
        },
      });

      expect(await comments.checkAgain(id)).toBe("settled");
      expect((await commentRow(id))?.state ?? "gone").toBe(state);
    },
  );

  it("shows a late refusal to its writer only, and gives it to the team", async () => {
    const [ana, bruno] = [await writer(), await writer()];
    conversationOf(ana, bruno);
    const id = await held(ana.id, "You idiot", HOUR);
    const { waiting: comments, queued } = waiting("refuse");

    await comments.checkAgain(id);

    expect(await seenBy(ana.id, id)).toEqual({ state: "refused" });
    expect(await seenBy(bruno.id, id)).toBeNull();
    const [item] = await itemsAbout(ana.id);
    expect(item).toMatchObject({
      kind: "refused",
      comment_id: id,
      body: "You idiot",
    });
    expect(queued).toEqual([["tellTeam", item.id]]);
  });

  it("keeps a late offer of help for its writer until it was shown", async () => {
    const [ana, bruno] = [await writer(), await writer()];
    conversationOf(ana, bruno);
    const id = await held(ana.id, "I don't want to be alive", HOUR);
    const { waiting: late, queued } = waiting("help");
    const comments = new CommentsService(db, cache, {
      check: answering("help").check,
      jobs: recordedJobs().jobs,
    });
    await comments
      .send(ana.id, "said at once", await somewhere())
      .catch(() => {});

    await late.checkAgain(id);

    const [, item] = await itemsAbout(ana.id);
    expect(item).toMatchObject({ kind: "help", urgent: true, comment_id: id });
    expect(queued).toEqual([["tellTeam", item.id]]);
    expect(await seenBy(ana.id, id)).toBeNull();
    expect(await comments.helpToShow(ana.id)).toEqual([id]);
    expect(await comments.helpToShow(bruno.id)).toEqual([]);

    await comments.helpShown(bruno.id, id);
    expect(await comments.helpToShow(ana.id)).toEqual([id]);
    await comments.helpShown(ana.id, id);
    expect(await comments.helpToShow(ana.id)).toEqual([]);
  });
});
