import { describe, expect, it } from "bun:test";
import { commentAudience } from "../moderation/comments/comment-audience";
import { WaitingComments } from "../moderation/comments/waiting-comments";
import {
  answering,
  commentRow,
  commentsBy,
  conn,
  itemsAbout,
  signedIn,
} from "../moderation/moderation.test-helpers";
import shared from "../shared/shared.plugin";
import {
  type Friend,
  PLAN_DAYS,
  finishDay,
  groupOf,
  join,
  leave,
  newcomer,
  outOf,
  talking,
  theCheckAnswers,
  today,
  together,
  useSharedPlans,
} from "./plan-groups.test-helpers";

useSharedPlans();

const inOne = async (...names: string[]) => {
  const { ana, ...rest } = await together(...names);
  return { ...rest, ana: ana.reader, run: ana.run };
};

const say = (reader: Friend, group: string, text: string, day = 1) =>
  reader.call("POST", `/plan-groups/${group}/days/${day}/comments`, { text });

const read = (reader: Friend, group: string, day = 1) =>
  reader.call("GET", `/plan-groups/${group}/days/${day}/comments`);

const texts = async (reader: Friend, group: string, day = 1) =>
  (await read(reader, group, day)).body.comments.map(
    ({ text }: { text: string }) => text,
  );

const counts = async (reader: Friend, group: string) =>
  (await groupOf(reader, group)).body.comments;

describe("the comments of a day", () => {
  it("are read by everyone in it, oldest first, on the day they were written on", async () => {
    const { group, ana, others } = await inOne("Bruno");
    const [{ reader: bruno }] = others;
    const sent = await say(ana, group.id, "Hope is not a wish.", 3);
    await say(bruno, group.id, "Verse 5 stayed with me.", 3);
    await say(bruno, group.id, "Ahead of time.", PLAN_DAYS);

    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({
      text: "Hope is not a wish.",
      status: "published",
      person: { first_name: "Ana", you: true },
    });
    const { body } = await read(bruno, group.id, 3);
    expect(body.comments).toEqual([
      {
        id: sent.body.id,
        person: {
          id: ana.id,
          first_name: "Ana",
          full_name: "Ana Lima",
          picture: null,
          hidden: false,
          you: false,
        },
        text: "Hope is not a wish.",
        sent_at: sent.body.sent_at,
        status: "published",
      },
      expect.objectContaining({ text: "Verse 5 stayed with me." }),
    ]);
    expect(await counts(ana, group.id)).toEqual([
      { day_number: 3, count: 2 },
      { day_number: PLAN_DAYS, count: 1 },
    ]);
  });

  it("are refused on a day the plan does not have", async () => {
    const { group, ana } = await inOne();
    expect((await say(ana, group.id, "Hello", PLAN_DAYS + 1)).status).toBe(404);
    expect(await commentsBy(ana.id)).toEqual([]);
  });

  it("go on after someone has finished the plan", async () => {
    const { group, ana, run, others } = await inOne("Bruno");
    for (let day = 1; day <= PLAN_DAYS; day++) await finishDay(ana, run, day);
    await say(others[0].reader, group.id, "Two days later.", PLAN_DAYS);
    expect(await texts(ana, group.id, PLAN_DAYS)).toEqual(["Two days later."]);
    expect((await say(ana, group.id, "Still here.", 7)).status).toBe(200);
  });

  it("are all there for someone who joins later, also those of who left or was removed", async () => {
    const { group, ana, others } = await inOne("Bruno", "Clara");
    const [{ reader: bruno }, { reader: clara }] = others;
    await say(ana, group.id, "One");
    await say(bruno, group.id, "Two");
    await say(clara, group.id, "Three");
    await outOf(group.id, bruno);
    await outOf(group.id, clara, true);

    const davi = await newcomer("Davi");
    await join(davi, group.invite_code);

    expect(await texts(davi, group.id)).toEqual(["One", "Two", "Three"]);
    const { body } = await read(davi, group.id);
    expect(body.comments[1].person.first_name).toBe("Bruno");
  });

  it("are not published by the check once their writer has left", async () => {
    const { group, ana, others } = await inOne("Bruno");
    const [{ reader: bruno }] = others;
    theCheckAnswers("wait");
    const { body } = await say(bruno, group.id, "Slow words");
    expect(body.status).toBe("waiting");
    expect(await texts(ana, group.id)).toEqual([]);
    await outOf(group.id, bruno);

    await new WaitingComments(shared.store.db, {
      check: answering("publish").check,
    }).checkAgain(body.id);

    expect((await commentRow(body.id))?.state).toBe("unsent");
  });

  it("do not stop a person leaving while the check publishes one of theirs", async () => {
    const { group, others } = await inOne("Bruno");
    const [{ reader: bruno }] = others;
    theCheckAnswers("wait");
    const { body } = await say(bruno, group.id, "Slow words");
    let leaving: Promise<unknown> = Promise.resolve();
    const read = async (text: string) => {
      const out = Promise.withResolvers<void>();
      leaving = conn()
        .transaction()
        .execute(async (trx) => {
          await trx
            .updateTable("plan_group_members")
            .set({ left_at: new Date() })
            .where("user_id", "=", bruno.id)
            .execute();
          out.resolve();
          await Bun.sleep(150);
          await trx
            .selectFrom("comments")
            .select("id")
            .where("author_id", "=", bruno.id)
            .forUpdate()
            .execute();
        });
      await out.promise;
      return answering("publish").check.read(text);
    };

    const checked = new WaitingComments(shared.store.db, {
      check: { read },
    }).checkAgain(body.id);

    expect(await checked).toBe("settled");
    await leaving;
    expect((await commentRow(body.id))?.state).toBe("unsent");
  });

  it.each([
    ["help", "COMMENT_HELP"],
    ["refuse", "COMMENT_REFUSED"],
  ] as const)(
    "are not kept, but reach the team, when the plan is gone before the answer: %s",
    async (outcome, error) => {
      const { group, ana } = await inOne();
      theCheckAnswers(outcome, () => leave(ana, group.id));

      const answer = await say(ana, group.id, "Heavy words");

      expect([answer.status, answer.body.error]).toEqual([422, error]);
      expect(await commentsBy(ana.id)).toEqual([]);
      expect(await itemsAbout(ana.id)).toEqual([
        expect.objectContaining({
          body: "Heavy words",
          comment_id: null,
          comment_gone_at: expect.any(Date),
        }),
      ]);
    },
  );

  it("are not kept for the check of later when their writer left and deleted everything", async () => {
    const { group, others } = await inOne("Bruno");
    const [{ reader: bruno }] = others;
    theCheckAnswers("wait", () => leave(bruno, group.id, true));
    expect((await say(bruno, group.id, "Slow words")).status).toBe(404);
    expect(await commentsBy(bruno.id)).toEqual([]);
  });

  it("are the newest 500 on a day with more, oldest first", async () => {
    const { group, ana } = await inOne();
    const at = Date.now();
    await conn()
      .insertInto("comments")
      .values(
        Array.from({ length: 501 }, (_, index) => ({
          group_id: group.id,
          day_number: 1,
          author_id: ana.id,
          body: `Number ${index}`,
          state: "published",
          created_at: new Date(at + index),
        })),
      )
      .execute();
    const shown = await texts(ana, group.id);
    expect([shown.length, shown[0], shown.at(-1)]).toEqual([
      500,
      "Number 1",
      "Number 500",
    ]);
  });

  it("are not sent for a person whose place is going away at that moment", async () => {
    const { group, others } = await inOne("Bruno");
    const [{ reader: bruno }] = others;
    let leaving: Promise<unknown> = Promise.resolve();
    let answered = false;
    await conn()
      .transaction()
      .execute(async (trx) => {
        await trx
          .updateTable("plan_group_members")
          .set({ left_at: new Date() })
          .where("group_id", "=", group.id)
          .where("user_id", "=", bruno.id)
          .execute();
        leaving = say(bruno, group.id, "Last words").then((answer) => {
          answered = true;
          return answer;
        });
        await Bun.sleep(150);
        expect(answered).toBe(false);
      });
    expect(await leaving).toMatchObject({ status: 404 });
    expect(await commentsBy(bruno.id)).toEqual([]);
  });
});

describe("Talk It Over turned off for the host", () => {
  it("hides the comments, refuses new ones, and brings them back when it is on again", async () => {
    const { group, ana, others } = await inOne("Bruno");
    const [{ reader: bruno }] = others;
    await say(bruno, group.id, "Before");
    await talking(ana, false);
    await talking(bruno, true);

    expect(await counts(bruno, group.id)).toBeNull();
    expect((await read(bruno, group.id)).status).toBe(404);
    expect((await say(bruno, group.id, "During")).status).toBe(404);
    expect(await commentsBy(bruno.id)).toHaveLength(1);
    expect((await finishAndCheck(bruno, others[0].run)).day_complete).toBe(
      true,
    );

    await talking(ana, true);
    expect(await texts(ana, group.id)).toEqual(["Before"]);
  });

  it("does not tell the team that the writer has left", async () => {
    const { group, ana } = await inOne("Bruno");
    const staff = await signedIn({ is_admin: true });
    theCheckAnswers("refuse");
    await say(ana, group.id, "Refused");
    theCheckAnswers("publish");
    await say(ana, group.id, "Another day", 2);
    const [{ id }] = await itemsAbout(ana.id);
    const seen = async () => {
      const path = `/admin/moderation/items/${id}`;
      const { writer_left, published_since } = (await staff.call("GET", path))
        .body;
      return { writer_left, published_since };
    };
    expect(await seen()).toEqual({ writer_left: false, published_since: null });

    await say(ana, group.id, "Same day");
    await talking(ana, false);
    expect(await seen()).toEqual({
      writer_left: false,
      published_since: expect.any(String),
    });

    await outOf(group.id, ana);
    expect((await seen()).writer_left).toBe(true);
  });
});

describe("a block between two people in a shared plan", () => {
  it("hides the comments both ways, keeps the people, and the count follows", async () => {
    const { group, ana, others } = await inOne("Bruno", "Clara");
    const [{ reader: bruno }, { reader: clara }] = others;
    await say(ana, group.id, "From Ana");
    await say(bruno, group.id, "From Bruno");

    const blocked = await ana.call("PUT", `/people/${bruno.id}/block`);
    expect(blocked.status).toBe(200);

    expect(await texts(ana, group.id)).toEqual(["From Ana"]);
    expect(await texts(bruno, group.id)).toEqual(["From Bruno"]);
    expect(await texts(clara, group.id)).toEqual(["From Ana", "From Bruno"]);
    expect(await counts(ana, group.id)).toEqual([{ day_number: 1, count: 1 }]);
    expect(await counts(clara, group.id)).toEqual([
      { day_number: 1, count: 2 },
    ]);
    const { body } = await groupOf(ana, group.id);
    expect(body.people).toHaveLength(3);

    await ana.call("DELETE", `/people/${bruno.id}/block`);
    expect(await texts(ana, group.id)).toEqual(["From Ana", "From Bruno"]);
    expect(await texts(bruno, group.id)).toEqual(["From Ana", "From Bruno"]);
  });

  it("reaches someone who left and whose comments are still there, and nobody outside", async () => {
    const { group, ana, others } = await inOne("Bruno", "Clara");
    const [{ reader: bruno }, { reader: clara }] = others;
    await say(bruno, group.id, "From Bruno");
    await outOf(group.id, bruno);
    await outOf(group.id, clara);
    const block = (who: Friend, whom: Friend) =>
      who.call("PUT", `/people/${whom.id}/block`);
    expect((await block(ana, clara)).status).toBe(404);
    expect((await block(bruno, ana)).status).toBe(404);
    expect((await block(ana, bruno)).status).toBe(200);
    expect(await texts(ana, group.id)).toEqual([]);
  });
});

describe("a report", () => {
  it("takes the comments that came before it on that day, and only those", async () => {
    const { group, ana, others } = await inOne("Bruno");
    const [{ reader: bruno }] = others;
    const first = await say(ana, group.id, "First");
    await say(ana, group.id, "Another day", 2);
    const bad = await say(bruno, group.id, "Unkind");
    await say(ana, group.id, "After");

    const { status } = await ana.call(
      "POST",
      `/comments/${bad.body.id}/reports`,
      { reason: "insult" },
    );

    expect(status).toBe(200);
    const comment = await commentRow(bad.body.id);
    if (!comment) throw new Error("no comment");
    expect(await commentAudience().before(conn(), comment, 5)).toEqual([
      first.body.id,
    ]);
    expect(await texts(ana, group.id)).toEqual(["First", "After"]);
  });

  it("is refused for a comment of a shared plan the person is not in", async () => {
    const { group, ana } = await inOne();
    const { body } = await say(ana, group.id, "Words");
    const stranger = await newcomer("Eva");
    const { status } = await stranger.call(
      "POST",
      `/comments/${body.id}/reports`,
      { reason: "insult" },
    );
    expect(status).toBe(404);
  });
});

async function finishAndCheck(reader: Friend, run: string) {
  await finishDay(reader, run, 1);
  const { body } = await reader.call(
    "PUT",
    `/reading-plans/me/${run}/progress`,
    { day_number: 1, position: 1, completed: true, today: today() },
  );
  return body;
}
