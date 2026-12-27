import { describe, expect, it } from "bun:test";
import { conn, signedOut } from "../moderation/moderation.test-helpers";
import planGroupsPlugin from "./plan-groups.plugin";
import {
  type Friend,
  PLAN_DAYS,
  finishDay,
  friend,
  groupOf,
  outOf,
  runOf,
  startAlone,
  today,
  together,
  useSharedPlans,
} from "./plan-groups.test-helpers";

useSharedPlans();

const daysRead = async (reader: Friend, group: string) =>
  Object.fromEntries(
    (await groupOf(reader, group)).body.people.map(
      (person: { first_name: string; finished_days: number[] }) => [
        person.first_name,
        person.finished_days,
      ],
    ),
  );

const plansOf = async (reader: Friend) =>
  (await reader.call("GET", `/reading-plans/me?today=${today()}`)).body;

const everyGroupRoute = (group: string) =>
  planGroupsPlugin.routes
    .filter(({ path }) => path.startsWith("/plan-groups/:groupId"))
    .map(({ method, path }) => ({
      method,
      path: `${path
        .replace(":groupId", group)
        .replace(":userId", crypto.randomUUID())
        .replace(":day", "1")}${method === "POST" ? "" : `?today=${today()}`}`,
      body:
        method === "GET"
          ? undefined
          : { today: today(), text: "Hello", delete_comments: false },
    }));

describe("the people in a shared plan", () => {
  it("are shown with the days each one has finished, and nothing else", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
    const [bruno, clara] = others;
    await finishDay(ana.reader, ana.run, 1);
    await finishDay(ana.reader, ana.run, 3);
    await finishDay(bruno.reader, bruno.run, 3);

    const { body } = await groupOf(clara.reader, group.id);

    expect(body.people).toEqual([
      {
        id: ana.reader.id,
        first_name: "Ana",
        full_name: "Ana Lima",
        picture: null,
        hidden: false,
        you: false,
        host: true,
        finished_days: [1, 3],
      },
      expect.objectContaining({
        first_name: "Bruno",
        host: false,
        finished_days: [3],
      }),
      expect.objectContaining({ first_name: "Clara", finished_days: [] }),
    ]);
  });

  it("lose the check of a day when they untick a passage of it", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await finishDay(bruno.reader, bruno.run, 1);
    await finishDay(bruno.reader, bruno.run, 2);

    await bruno.reader.call("PUT", `/reading-plans/me/${bruno.run}/progress`, {
      day_number: 1,
      position: 1,
      completed: false,
      today: today(),
    });

    expect(await daysRead(ana.reader, group.id)).toEqual({
      Ana: [],
      Bruno: [2],
    });
  });

  it("each keep their own ticks, streak and badges", async () => {
    const { ana, others } = await together("Bruno");
    const [bruno] = others;
    for (let day = 1; day <= PLAN_DAYS; day++)
      await finishDay(ana.reader, ana.run, day);

    const his = await runOf(bruno.reader, bruno.run);
    expect(his).toMatchObject({ status: "active", completed_days: 0 });
    const { body: streak } = await bruno.reader.call(
      "GET",
      `/reading-plans/me/streak?today=${today()}`,
    );
    expect(streak.current).toBe(0);
    const { body: badges } = await bruno.reader.call(
      "GET",
      `/reading-plans/me/badges?today=${today()}`,
    );
    expect(
      badges.badges.find(
        ({ kind }: { kind: string }) => kind === "plan_completed",
      ).count,
    ).toBe(0);
  });

  it("are without the name and picture the team hid, except to that person", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    const talk = `/plan-groups/${group.id}/days/1/comments`;
    await bruno.reader.call("POST", talk, { text: "Words" });
    await conn()
      .updateTable("user")
      .set({ imageSrc: "https://example.test/bruno.png" })
      .where("id", "=", bruno.reader.id)
      .execute();
    await conn()
      .insertInto("hidden_profiles")
      .values({ user_id: bruno.reader.id })
      .execute();
    const brunoSeenBy = async (reader: Friend) => {
      const inPlan = (await groupOf(reader, group.id)).body.people;
      const inTalk = (await reader.call("GET", talk)).body.comments;
      return [inPlan[1], inTalk[0].person];
    };
    for (const person of await brunoSeenBy(ana.reader))
      expect(person).toMatchObject({
        first_name: null,
        full_name: null,
        picture: null,
        hidden: true,
      });
    for (const person of await brunoSeenBy(bruno.reader))
      expect(person).toMatchObject({
        first_name: "Bruno",
        picture: "https://example.test/bruno.png",
        hidden: true,
      });
  });

  it("cannot tick for one another", async () => {
    const { group, ana, others } = await together("Bruno");
    await finishDay(ana.reader, others[0].run, 1);
    expect(await daysRead(ana.reader, group.id)).toEqual({
      Ana: [],
      Bruno: [],
    });
  });

  it("answer to nobody outside: someone else, who left, who was removed, and no account", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
    const [bruno, clara] = others;
    const talk = `/plan-groups/${group.id}/days/1/comments`;
    expect((await ana.reader.call("GET", talk)).status).toBe(200);
    await outOf(group.id, bruno.reader, false);
    await outOf(group.id, clara.reader, true);
    const stranger = await friend("Eva");
    const routes = everyGroupRoute(group.id);
    expect(routes.length).toBeGreaterThan(1);

    for (const { method, path, body } of routes) {
      for (const reader of [stranger, bruno.reader, clara.reader]) {
        const answer = await reader.call(method, path, body);
        expect([method, path, answer.status]).toEqual([method, path, 404]);
        const unknown = await reader.call(
          method,
          path.replace(group.id, crypto.randomUUID()),
          body,
        );
        expect(answer.body.message).toBe(unknown.body.message);
      }
      expect((await signedOut(method, path, body)).status).toBe(401);
    }
  });
});

describe("a reader's own plans", () => {
  it("say which shared plan each one is in, finished or not", async () => {
    const { group, ana, others } = await together("Bruno");
    const alone = await startAlone(ana.reader, { slug: "forgiveness" });
    expect((await runOf(ana.reader, ana.run)).group_id).toBe(group.id);
    expect((await runOf(ana.reader, alone)).group_id).toBeNull();
    const [bruno] = others;
    for (let day = 1; day <= PLAN_DAYS; day++)
      await finishDay(bruno.reader, bruno.run, day);

    const mine = await plansOf(bruno.reader);

    expect(mine.active).toEqual([]);
    expect(mine.completed).toEqual([
      expect.objectContaining({
        subscription_id: bruno.run,
        group_id: group.id,
      }),
    ]);
    expect((await groupOf(bruno.reader, group.id)).status).toBe(200);
    expect(await daysRead(ana.reader, group.id)).toMatchObject({
      Bruno: [1, 2, 3, 4, 5, 6, 7],
    });
  });

  it("stop saying it once the person is out", async () => {
    const { group, others } = await together("Bruno");
    const [bruno] = others;
    await outOf(group.id, bruno.reader, false);
    expect((await runOf(bruno.reader, bruno.run)).group_id).toBeNull();
    expect((await plansOf(bruno.reader)).active[0].group_id).toBeNull();
  });
});
