import { afterEach, describe, expect, it } from "bun:test";
import shared from "../../shared/shared.plugin";
import type { CheckResult } from "../check/comment-check";
import {
  agree,
  answering,
  commentsBy,
  conn,
  conversationOf,
  forgetPeople,
  itemsAbout,
  person,
  recordedJobs,
  somewhere,
  stop,
  writer,
} from "../moderation.test-helpers";
import { setCommentAudience } from "./comment-audience";
import { visibleTo } from "./comment-visibility";
import { CommentsService } from "./comments.service";

afterEach(async () => {
  setCommentAudience();
  await forgetPeople();
});

function service(...results: (CheckResult | CheckResult["outcome"])[]) {
  const { check, read } = answering(...results);
  const { jobs, queued } = recordedJobs();
  const { db, cache } = shared.store;
  return {
    read,
    queued,
    comments: new CommentsService(db, cache, { check, jobs }),
  };
}

const answer = (sending: Promise<unknown>) =>
  sending.then(
    () => "sent",
    (error: { code: string }) => error.code,
  );

const send = async (
  comments: CommentsService,
  authorId: string,
  text: string,
) => comments.send(authorId, text, await somewhere());

const seenBy = async (viewerId: string, authorId: string) => {
  const rows = await conn()
    .selectFrom("comments")
    .select("body")
    .where("author_id", "=", authorId)
    .where(visibleTo(viewerId))
    .execute();
  return rows.map(({ body }) => body);
};

describe("sending a comment", () => {
  it("publishes an ordinary one, for everyone it is for", async () => {
    const [ana, bruno] = [await writer(), await writer()];
    conversationOf(ana, bruno);
    const { comments, queued } = service("publish");

    const sent = await send(comments, ana.id, "  This verse carried me.  ");

    expect(sent).toMatchObject({
      body: "This verse carried me.",
      state: "published",
    });
    expect(sent.published_at).toBeInstanceOf(Date);
    expect(await seenBy(bruno.id, ana.id)).toEqual(["This verse carried me."]);
    expect(await itemsAbout(ana.id)).toEqual([]);
    expect(queued).toEqual([]);
  });

  it.each([
    ["only spaces", "  \n  ", "VALIDATION_ERROR"],
    ["1,001 characters", "a".repeat(1001), "VALIDATION_ERROR"],
    ["1,000 characters and spaces around", ` ${"a".repeat(1000)} `, "sent"],
    ["1,000 emoji", "🙏".repeat(1000), "sent"],
  ])("%s: %3$s", async (_name, text, expected) => {
    const ana = await writer();
    conversationOf(ana);
    const { comments, read } = service("publish");

    expect(await answer(send(comments, ana.id, text))).toBe(expected);
    expect(read.length).toBe(expected === "sent" ? 1 : 0);
  });

  it("refuses an account that has not agreed to the current terms, without reading the comment", async () => {
    const [never, before] = [await person(), await person()];
    await agree(before.id, 0);
    conversationOf(never, before);
    const { comments, read } = service("publish");

    for (const { id } of [never, before]) {
      expect(await answer(send(comments, id, "words"))).toBe("TERMS_REQUIRED");
      expect(await commentsBy(id)).toEqual([]);
    }
    expect(read).toEqual([]);

    await comments.agree(never.id, 1);
    expect(await answer(send(comments, never.id, "words"))).toBe("sent");
  });

  it("refuses a person staff stopped", async () => {
    const ana = await writer();
    conversationOf(ana);
    await stop(ana.id);
    const { comments, read } = service("publish");

    expect(await answer(send(comments, ana.id, "words"))).toBe(
      "COMMENTING_STOPPED",
    );
    expect(read).toEqual([]);
  });

  it.each([
    ["was stopped", "COMMENTING_STOPPED"],
    ["left the conversation", "NOT_FOUND"],
  ])(
    "publishes nothing for a person who %s while the check was reading",
    async (what, expected) => {
      const ana = await writer();
      const { leave } = conversationOf(ana);
      const { db, cache } = shared.store;
      const comments = new CommentsService(db, cache, {
        jobs: recordedJobs().jobs,
        check: {
          read: async () => {
            if (what === "was stopped") await stop(ana.id);
            else leave(ana);
            return { outcome: "publish", language: "en" };
          },
        },
      });

      expect(await answer(send(comments, ana.id, "words"))).toBe(expected);
      expect(await commentsBy(ana.id)).toEqual([]);
    },
  );

  it("refuses the 11th in ten minutes, counting refused ones", async () => {
    const ana = await writer();
    conversationOf(ana);
    const { comments } = service("refuse", "publish");

    const answers: string[] = [];
    for (let i = 0; i < 11; i++)
      answers.push(await answer(send(comments, ana.id, `words ${i}`)));

    expect(answers).toEqual([
      "COMMENT_REFUSED",
      ...Array(9).fill("sent"),
      "TOO_MANY",
    ]);
    expect((await commentsBy(ana.id)).length).toBe(10);
  });

  it("keeps a refused comment from everyone and gives it to the team, with its rule", async () => {
    const [ana, bruno] = [await writer(), await writer()];
    conversationOf(ana, bruno);
    const { comments, queued } = service("refuse");

    expect(await answer(send(comments, ana.id, "You idiot"))).toBe(
      "COMMENT_REFUSED",
    );

    expect(await seenBy(bruno.id, ana.id)).toEqual([]);
    expect(await seenBy(ana.id, ana.id)).toEqual([]);
    const [comment] = await commentsBy(ana.id);
    expect(comment).toMatchObject({ state: "refused", answered_late: false });
    const [item, ...others] = await itemsAbout(ana.id);
    expect(others).toEqual([]);
    expect(item).toMatchObject({
      kind: "refused",
      comment_id: comment.id,
      body: "You idiot",
      rule: "insult",
      language: "en",
      urgent: false,
      safety: false,
    });
    expect(queued).toEqual([["tellTeam", item.id]]);
  });

  it("marks what involves a minor as urgent", async () => {
    const ana = await writer();
    conversationOf(ana);
    const { comments } = service({
      outcome: "refuse",
      rule: "minors",
      language: "en",
    });

    await answer(send(comments, ana.id, "words"));

    expect(await itemsAbout(ana.id)).toMatchObject([
      {
        rule: "minors",
        urgent: true,
        urgent_at: expect.any(Date),
        safety: false,
      },
    ]);
  });

  it("offers help to someone in danger, and puts it ahead for the team", async () => {
    const [ana, bruno] = [await writer(), await writer()];
    conversationOf(ana, bruno);
    const { comments, queued } = service({
      outcome: "help",
      rule: null,
      language: "pt",
    });

    expect(await answer(send(comments, ana.id, "Não quero mais viver"))).toBe(
      "COMMENT_HELP",
    );

    expect(await seenBy(bruno.id, ana.id)).toEqual([]);
    const [item] = await itemsAbout(ana.id);
    expect(item).toMatchObject({
      kind: "help",
      urgent: true,
      safety: true,
      language: "pt",
      rule: null,
    });
    expect(queued).toEqual([["tellTeam", item.id]]);
  });

  it("holds a comment the check could not answer, for its writer only", async () => {
    const [ana, bruno] = [await writer(), await writer()];
    conversationOf(ana, bruno);
    const { comments, queued } = service("wait");

    const sent = await send(comments, ana.id, "words");

    expect(sent).toMatchObject({ state: "waiting", published_at: null });
    expect(await seenBy(ana.id, ana.id)).toEqual(["words"]);
    expect(await seenBy(bruno.id, ana.id)).toEqual([]);
    expect(await itemsAbout(ana.id)).toEqual([]);
    expect(queued).toEqual([["checkAgain", sent.id]]);
  });

  it("goes nowhere when the account is deleted while it is being read", async () => {
    const ana = await writer();
    conversationOf(ana);
    const { db, cache } = shared.store;
    const check = {
      read: async (): Promise<CheckResult> => {
        await conn().deleteFrom("user").where("id", "=", ana.id).execute();
        return { outcome: "refuse", rule: "insult", language: "en" };
      },
    };
    const comments = new CommentsService(db, cache, {
      check,
      jobs: recordedJobs().jobs,
    });

    expect(await answer(send(comments, ana.id, "words"))).toBe("NOT_FOUND");
  });

  it("goes nowhere while no place for comments exists", async () => {
    const ana = await writer();
    const { comments, read } = service("publish");

    expect(await answer(send(comments, ana.id, "words"))).toBe("NOT_FOUND");
    expect(read).toEqual([]);
  });
});
