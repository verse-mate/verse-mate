import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import { loadTranslatedNames } from "database/data/reading-plans/translations/load";
import { conn } from "../../moderation/moderation.test-helpers";
import { withoutTextsIn } from "../../reading-plans/seed-data.test-helpers";
import type {
  PushClient,
  PushMessage,
  PushSendResult,
} from "../../shared/notification/push-client";
import shared from "../../shared/shared.plugin";
import {
  type Friend,
  finishDay,
  friend,
  join,
  leave,
  runOf,
  shared as sharedPlan,
  talking,
  theCheckAnswers,
  today,
  together,
  told,
  useSharedPlans,
} from "../plan-groups.test-helpers";
import { FriendNotices } from "./friend-notices";
import { type News, friendNoticesQueue, noticeJobs } from "./notice-jobs";

class Phones implements PushClient {
  readonly got: PushMessage[] = [];
  readonly failing = new Map<string, string>();

  async send(messages: PushMessage[]): Promise<PushSendResult[]> {
    return messages.map((message) => {
      const error = this.failing.get(message.to);
      if (error) return { token: message.to, ok: false, error };
      this.got.push(message);
      return { token: message.to, ok: true };
    });
  }
}

let phones: Phones;

useSharedPlans();
beforeEach(() => {
  phones = new Phones();
});

const news = () => told.splice(0);

const deliver = async (items = news()) => {
  const { db, cache } = shared.store;
  const notices = new FriendNotices(db, cache, phones);
  for (const item of items) await notices.tell(item);
};

const phoneOf = async (
  reader: Friend,
  { friendsActivity = true, name = "phone" } = {},
) => {
  const token = `ExponentPushToken[${name}-${reader.id}]`;
  const { status } = await reader.call("PUT", "/notifications/device", {
    token,
    platform: "ios",
    friendsActivity,
  });
  if (status !== 200) throw new Error(`device not registered: ${status}`);
  return token;
};

const write = (reader: Friend, group: string, text: string, day = 3) =>
  reader.call("POST", `/plan-groups/${group}/days/${day}/comments`, { text });

const daysLater = (reader: Friend, hours: number) =>
  conn()
    .updateTable("plan_group_notices")
    .set({ sent_at: new Date(Date.now() - hours * 60 * 60 * 1000) })
    .where("user_id", "=", reader.id)
    .execute();

const bodies = () => phones.got.map(({ body }) => body);

describe("a notice about a friend", () => {
  it("says who joined, to everyone else in the plan", async () => {
    const { group, ana, others } = await together("Clara");
    const [clara] = others;
    const [anas, claras] = [
      await phoneOf(ana.reader),
      await phoneOf(clara.reader),
    ];
    const bruno = await friend("Bruno");
    await phoneOf(bruno);

    await join(bruno, group.invite_code);
    await join(bruno, group.invite_code);
    await deliver();

    expect(phones.got).toHaveLength(2);
    expect(phones.got).toContainEqual({
      to: anas,
      title: "Hope",
      body: "Bruno joined you",
      channelId: "friends-activity",
      data: {
        type: "friends_activity",
        subscriptionId: ana.run,
        slug: "hope",
      },
    });
    expect(phones.got.map(({ to }) => to)).toContain(claras);
  });

  it("comes once in 24 hours, whatever the friends do", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
    const [bruno, clara] = others;
    await phoneOf(ana.reader);

    await finishDay(bruno.reader, bruno.run, 3);
    await write(bruno.reader, group.id, "Words");
    await finishDay(clara.reader, clara.run, 3);
    await deliver();

    expect(phones.got).toHaveLength(1);
    expect(phones.got[0]).toMatchObject({
      body: "Bruno read Day 3",
      data: { subscriptionId: ana.run, dayNumber: 3 },
    });

    await daysLater(ana.reader, 23);
    await finishDay(clara.reader, clara.run, 4);
    await deliver();
    expect(phones.got).toHaveLength(1);

    await daysLater(ana.reader, 25);
    await finishDay(clara.reader, clara.run, 5);
    await deliver();
    expect(bodies()).toEqual(["Bruno read Day 3", "Clara read Day 5"]);
  });

  it("counts the 24 hours across every shared plan", async () => {
    const { ana, others } = await together("Bruno");
    await phoneOf(ana.reader);
    const second = await sharedPlan(ana.reader, {
      slug: "forgiveness",
      start_date: today(),
    });
    await finishDay(others[0].reader, others[0].run, 1);
    await join(await friend("Davi"), second.group.invite_code);
    await deliver();
    expect(bodies()).toEqual(["Bruno read Day 1"]);
  });

  it("is one when two happen at the same moment", async () => {
    const { ana, others } = await together("Bruno", "Clara");
    await phoneOf(ana.reader);
    for (const { reader, run } of others) await finishDay(reader, run, 1);
    await Promise.all(news().map((item) => deliver([item])));
    expect(phones.got).toHaveLength(1);
  });

  it("says that someone wrote, never what", async () => {
    const { group, ana, others } = await together("Bruno");
    await phoneOf(ana.reader);
    await write(others[0].reader, group.id, "Something private");
    await deliver();
    expect(bodies()).toEqual(["Bruno wrote about Day 3"]);
    expect(JSON.stringify(phones.got)).not.toContain("private");
  });

  it("waits for the comment to be published, and is dropped with it", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await phoneOf(ana.reader);
    theCheckAnswers("refuse");
    await write(bruno.reader, group.id, "Refused");
    expect(news()).toEqual([]);

    theCheckAnswers("publish");
    const { body } = await write(bruno.reader, group.id, "Taken back");
    await bruno.reader.call("DELETE", `/comments/${body.id}`);
    await deliver();
    expect(phones.got).toEqual([]);
  });

  it.each([
    [
      "de-DE",
      "Bruno hat Tag 2 gelesen",
      "Bruno hat über Tag 2 geschrieben",
      "Bruno liest jetzt mit dir",
    ],
    [
      "es",
      "Bruno leyó el día 2",
      "Bruno escribió sobre el día 2",
      "Bruno ahora lee contigo",
    ],
    [
      "fr",
      "Bruno a lu le jour 2",
      "Bruno a écrit sur le jour 2",
      "Bruno lit maintenant avec vous",
    ],
    [
      "pt-BR",
      "Bruno leu o dia 2",
      "Bruno escreveu sobre o dia 2",
      "Bruno agora lê com você",
    ],
    ["ja", "Bruno read Day 2", "Bruno wrote about Day 2", "Bruno joined you"],
  ])("is in the reader's language: %s", async (language, ...expected) => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await phoneOf(ana.reader);
    await conn()
      .updateTable("user")
      .set({ preferred_language: language })
      .where("id", "=", ana.reader.id)
      .execute();
    await finishDay(bruno.reader, bruno.run, 2);
    await write(bruno.reader, group.id, "Words", 2);
    const happened: News[] = [
      ...news(),
      { kind: "joined", group_id: group.id, person_id: bruno.reader.id },
    ];
    for (const item of happened) {
      await deliver([item]);
      await daysLater(ana.reader, 25);
    }
    expect(bodies()).toEqual(expected);
  });

  it("names the plan in English until its Portuguese name is published", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await phoneOf(ana.reader);
    await conn()
      .updateTable("user")
      .set({ preferred_language: "pt-BR" })
      .where("id", "=", ana.reader.id)
      .execute();
    const joined: News[] = [
      { kind: "joined", group_id: group.id, person_id: bruno.reader.id },
    ];
    await withoutTextsIn("pt", () => deliver(joined));
    await daysLater(ana.reader, 25);
    await deliver(joined);
    expect(phones.got.map(({ title, body }) => [title, body])).toEqual([
      ["Hope", "Bruno agora lê com você"],
      [loadTranslatedNames("pt").plans.hope.title, "Bruno agora lê com você"],
    ]);
  });

  it("names the plan in the language of the person who gets it", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
    const [bruno, clara] = others;
    const phonesOf = new Map([
      [await phoneOf(ana.reader), "Hope"],
      [await phoneOf(clara.reader), "Esperanza"],
    ]);
    await conn()
      .updateTable("user")
      .set({ preferred_language: "es-MX" })
      .where("id", "=", clara.reader.id)
      .execute();
    await finishDay(bruno.reader, bruno.run, 1);
    await deliver();
    expect(
      new Map(phones.got.map(({ to, title }) => [to, title as string])),
    ).toEqual(phonesOf);

    await conn()
      .updateTable("user")
      .set({ preferred_language: "de" })
      .where("id", "=", clara.reader.id)
      .execute();
    phones.got.length = 0;
    await daysLater(clara.reader, 25);
    await deliver([
      { kind: "joined", group_id: group.id, person_id: bruno.reader.id },
    ]);
    expect(phones.got.map(({ title }) => title)).toEqual(["Hope"]);
  });

  it("does not say the name the team hid", async () => {
    const { ana, others } = await together("Bruno");
    const [bruno] = others;
    await phoneOf(ana.reader);
    await conn()
      .insertInto("hidden_profiles")
      .values({ user_id: bruno.reader.id })
      .execute();
    await finishDay(bruno.reader, bruno.run, 1);
    await deliver();
    expect(bodies()).toEqual(["A VerseMate reader read Day 1"]);
  });

  it.each([
    ["the reader blocked the friend", 0, 1],
    ["the friend blocked the reader", 1, 0],
  ])("does not cross a block: %s", async (_name, from, to) => {
    const { ana, others } = await together("Bruno", "Clara");
    const [bruno, clara] = others;
    await phoneOf(ana.reader);
    const claras = await phoneOf(clara.reader);
    const pair = [ana.reader, bruno.reader];
    await pair[from].call("PUT", `/people/${pair[to].id}/block`);
    await finishDay(bruno.reader, bruno.run, 1);
    await deliver();
    expect(phones.got.map(({ to }) => to)).toEqual([claras]);
  });

  it("reaches no phone that did not ask, or that signed out", async () => {
    const { ana, others } = await together("Bruno");
    const [bruno] = others;
    const token = await phoneOf(ana.reader, { friendsActivity: false });
    await finishDay(bruno.reader, bruno.run, 1);
    await deliver();
    expect(phones.got).toEqual([]);

    await phoneOf(ana.reader);
    await ana.reader.call("DELETE", "/notifications/device", { token });
    await finishDay(bruno.reader, bruno.run, 2);
    await deliver();
    expect(phones.got).toEqual([]);

    await phoneOf(ana.reader);
    await finishDay(bruno.reader, bruno.run, 3);
    await deliver();
    expect(bodies()).toEqual(["Bruno read Day 3"]);
  });

  it("leaves the day free when no phone could be reached", async () => {
    const { ana, others } = await together("Bruno");
    const [bruno] = others;
    const token = await phoneOf(ana.reader);
    phones.failing.set(token, "ECONNRESET");
    await finishDay(bruno.reader, bruno.run, 1);
    await deliver();
    expect(phones.got).toEqual([]);

    phones.failing.clear();
    await finishDay(bruno.reader, bruno.run, 2);
    await deliver();
    expect(bodies()).toEqual(["Bruno read Day 2"]);
  });

  it("forgets a phone that no longer exists and reaches the other", async () => {
    const { ana, others } = await together("Bruno");
    const [bruno] = others;
    const old = await phoneOf(ana.reader, { name: "old" });
    const current = await phoneOf(ana.reader);
    phones.failing.set(old, "DeviceNotRegistered");
    await finishDay(bruno.reader, bruno.run, 1);
    await deliver();
    expect(phones.got.map(({ to }) => to)).toEqual([current]);
    const { deleted_at } = await conn()
      .selectFrom("device_tokens")
      .select("deleted_at")
      .where("token", "=", old)
      .executeTakeFirstOrThrow();
    expect(deleted_at).not.toBeNull();
  });

  it("is not about someone who has left", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await phoneOf(ana.reader);
    await finishDay(bruno.reader, bruno.run, 1);
    await leave(bruno.reader, group.id);
    await deliver();
    expect(phones.got).toEqual([]);
  });

  it("is not for someone who has left", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
    const [bruno, clara] = others;
    const anas = await phoneOf(ana.reader);
    await phoneOf(clara.reader);
    await leave(clara.reader, group.id);
    await finishDay(bruno.reader, bruno.run, 1);
    await deliver();
    expect(phones.got.map(({ to }) => to)).toEqual([anas]);
  });

  it("does not speak of a comment while comments are off", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await phoneOf(ana.reader);
    await write(bruno.reader, group.id, "Words");
    await talking(ana.reader, false);
    await deliver();
    expect(phones.got).toEqual([]);

    await finishDay(bruno.reader, bruno.run, 1);
    await deliver();
    expect(bodies()).toEqual(["Bruno read Day 1"]);
  });

  it("reaches no phone of an account that signed out everywhere", async () => {
    const { ana, others } = await together("Bruno");
    const [bruno] = others;
    await phoneOf(ana.reader);
    expect((await ana.reader.call("POST", "/auth/logout-all")).status).toBe(
      200,
    );
    await finishDay(bruno.reader, bruno.run, 1);
    await deliver();
    expect(phones.got).toEqual([]);
  });

  it("never stops what the reader was doing when the queue is down", async () => {
    const { others } = await together("Bruno");
    const [bruno] = others;
    spyOn(noticeJobs, "tell").mockRestore();
    const down = spyOn(friendNoticesQueue, "add").mockRejectedValue(
      new Error("no queue"),
    );
    try {
      await finishDay(bruno.reader, bruno.run, 1);
      expect(down).toHaveBeenCalledTimes(1);
      expect((await runOf(bruno.reader, bruno.run)).completed_days).toBe(1);
    } finally {
      down.mockRestore();
    }
  });

  it("does not come from a plan read alone", async () => {
    const { group, others } = await together("Bruno");
    const [bruno] = others;
    await leave(bruno.reader, group.id);
    await finishDay(bruno.reader, bruno.run, 1);
    expect(news()).toEqual([]);
  });
});
