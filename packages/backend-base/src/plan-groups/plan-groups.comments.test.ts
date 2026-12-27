import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { FEATURE_FLAGS } from "../feature-flags/feature-flags.registry";
import { pinFlag } from "../feature-flags/feature-flags.test-helpers";
import { CommentCheck } from "../moderation/check/comment-check";
import { commentAudience } from "../moderation/comments/comment-audience";
import { WaitingComments } from "../moderation/comments/waiting-comments";
import { moderationJobs } from "../moderation/moderation.jobs";
import {
  agree,
  answering,
  commentRow,
  commentsBy,
  conn,
  forgetPeople,
} from "../moderation/moderation.test-helpers";
import shared from "../shared/shared.plugin";
import {
  type Friend,
  PLAN_DAYS,
  finishDay,
  friend,
  groupOf,
  join,
  shared as sharedBy,
  today,
} from "./plan-groups.test-helpers";

const checkSpy = spyOn(CommentCheck.prototype, "read");
const jobSpies = [
  spyOn(moderationJobs, "checkAgain").mockResolvedValue(undefined),
  spyOn(moderationJobs, "tellTeam").mockResolvedValue(undefined),
  spyOn(moderationJobs, "checkReport").mockResolvedValue(undefined),
];

const theCheckAnswers = (outcome: "publish" | "wait" | "refuse") =>
  checkSpy.mockImplementation(answering(outcome).check.read);

beforeEach(() => {
  theCheckAnswers("publish");
});

afterEach(async () => {
  for (const spy of jobSpies) spy.mockClear();
  await forgetPeople();
});

const talking = (host: Friend, on: boolean) =>
  pinFlag(conn(), FEATURE_FLAGS.PLAN_COMMENTS, host.id, on);

const newcomer = async (name: string) => {
  const reader = await friend(name, { plans: false, groups: false });
  await agree(reader.id);
  return reader;
};

const together = async (...names: string[]) => {
  const ana = await friend("Ana");
  await agree(ana.id);
  await talking(ana, true);
  const { group, run } = await sharedBy(ana, { start_date: today() });
  const others = [];
  for (const name of names) {
    const reader = await newcomer(name);
    const { body } = await join(reader, group.invite_code);
    others.push({ reader, run: body.run.subscription_id as string });
  }
  return { group, ana, run: run.subscription_id, others };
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

const outOf = (group: string, reader: Friend, removed = false) =>
  conn()
    .updateTable("plan_group_members")
    .set({ left_at: new Date(), removed })
    .where("group_id", "=", group)
    .where("user_id", "=", reader.id)
    .execute();

const place = (group: string, day_number = 1) => ({
  group_id: group,
  day_number,
});

describe("the comments of a day", () => {
  it("are read by everyone in it, oldest first, on the day they were written on", async () => {
    const { group, ana, others } = await together("Bruno");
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
    const { group, ana } = await together();
    expect((await say(ana, group.id, "Hello", PLAN_DAYS + 1)).status).toBe(404);
    expect(await commentsBy(ana.id)).toEqual([]);
  });

  it("go on after someone has finished the plan", async () => {
    const { group, ana, run, others } = await together("Bruno");
    for (let day = 1; day <= PLAN_DAYS; day++) await finishDay(ana, run, day);
    await say(others[0].reader, group.id, "Two days later.", PLAN_DAYS);
    expect(await texts(ana, group.id, PLAN_DAYS)).toEqual(["Two days later."]);
    expect((await say(ana, group.id, "Still here.", 7)).status).toBe(200);
  });

  it("are all there for someone who joins later, also those of who left or was removed", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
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
    const { group, ana, others } = await together("Bruno");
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

  it("are not sent for a person whose place is going away at that moment", async () => {
    const { group, others } = await together("Bruno");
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
    const { group, ana, others } = await together("Bruno");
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
    const { group, ana } = await together();
    await say(ana, group.id, "Words");
    await talking(ana, false);
    expect(await commentAudience().isIn(conn(), ana.id, place(group.id))).toBe(
      true,
    );
    await outOf(group.id, ana);
    expect(await commentAudience().isIn(conn(), ana.id, place(group.id))).toBe(
      false,
    );
  });
});

describe("a block between two people in a shared plan", () => {
  it("hides the comments both ways, keeps the people, and the count follows", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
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
    const { group, ana, others } = await together("Bruno", "Clara");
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
    const { group, ana, others } = await together("Bruno");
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
    const { group, ana } = await together();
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
