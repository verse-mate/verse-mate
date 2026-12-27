import { describe, expect, it } from "bun:test";
import { conn, signedOut } from "../moderation/moderation.test-helpers";
import {
  type Friend,
  PLAN,
  addMember,
  askIfIn,
  finishDay,
  friend,
  groupOf,
  inDays,
  join,
  newcomer,
  outOf,
  runOf,
  shared,
  startAlone,
  stop,
  today,
  useSharedPlans,
} from "./plan-groups.test-helpers";

useSharedPlans();

const people = async (reader: Friend, group: string) =>
  (await groupOf(reader, group)).body.people.map(
    ({ first_name }: { first_name: string }) => first_name,
  );

const block = (blocker: Friend, blocked: Friend) =>
  conn()
    .insertInto("user_blocks")
    .values({ blocker_id: blocker.id, blocked_id: blocked.id })
    .execute();

const refused = ({
  status,
  body,
}: { status: number; body: { error: string; message: string } }) => ({
  status,
  error: body.error,
  message: body.message,
});

const UNAVAILABLE = {
  status: 404,
  error: "INVITE_UNAVAILABLE",
  message: "This invitation is no longer available",
};

describe("joining a shared plan", () => {
  it("adds the plan on the shared dates, with no flag on", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana, { start_date: inDays(2) });
    const bruno = await newcomer("Bruno");

    const { status, body } = await join(bruno, group.invite_code);

    expect(status).toBe(200);
    expect(body).toMatchObject({
      joined: true,
      new_account: true,
      badges_earned: [{ kind: "plan_started", level: 1 }],
      group: { id: group.id, invite_code: null },
      run: { slug: PLAN, start_date: inDays(2), day_due: 1, missed_days: [] },
    });
    expect(await people(ana, group.id)).toEqual(["Ana", "Bruno"]);
  });

  it("goes on with the host's flag off", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana);
    await conn()
      .updateTable("feature_flag_overrides")
      .set({ enabled: false })
      .where("user_id", "=", ana.id)
      .execute();
    const bruno = await newcomer("Bruno");
    expect((await join(bruno, group.invite_code)).status).toBe(200);
  });

  it("does not call new an account of more than a day", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana);
    const bruno = await newcomer("Bruno");
    await conn()
      .updateTable("user")
      .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
      .where("id", "=", bruno.id)
      .execute();
    const { body } = await join(bruno, group.invite_code);
    expect(body.new_account).toBe(false);
  });

  it("moves the plan the person was reading alone, with what they read", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana, { start_date: inDays(1) });
    const bruno = await friend("Bruno");
    const run = await startAlone(bruno, { daysAgo: 4 });
    for (const day of [1, 2, 3]) await finishDay(bruno, run, day);
    const before = await runOf(bruno, run);

    const { body } = await join(bruno, group.invite_code);

    expect(body.run).toMatchObject({
      subscription_id: run,
      start_date: inDays(1),
      completed_days: 3,
      missed_days: [],
    });
    expect(body.badges_earned).toEqual([]);
    const ticks = (days: { ticked: number[] }[]) =>
      days.map(({ ticked }) => ticked);
    expect(ticks(body.run.days)).toEqual(ticks(before.days));
    const mine = await bruno.call("GET", `/reading-plans/me?today=${today()}`);
    expect(mine.body.active).toHaveLength(1);
  });

  it("is refused to someone reading it in another shared plan, and changes neither", async () => {
    const [ana, clara, bruno] = await Promise.all(
      ["Ana", "Clara", "Bruno"].map((name) => friend(name)),
    );
    const other = await shared(clara, { start_date: today() });
    const { body: withClara } = await join(bruno, other.group.invite_code);
    const { group } = await shared(ana, { start_date: inDays(5) });

    const answer = await join(bruno, group.invite_code);

    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({
      error: "IN_ANOTHER_GROUP",
      details: { group_id: other.group.id },
    });
    expect(await people(ana, group.id)).toEqual(["Ana"]);
    expect(await people(clara, other.group.id)).toEqual(["Clara", "Bruno"]);
    expect((await runOf(bruno, withClara.run.subscription_id)).start_date).toBe(
      today(),
    );
  });

  it("only says whether the person is in it when that is all that is asked", async () => {
    const ana = await friend("Ana");
    const { group, run } = await shared(ana, { start_date: inDays(5) });
    const bruno = await friend("Bruno");
    const alone = await startAlone(bruno, { daysAgo: 4 });

    const answer = await askIfIn(bruno, group.invite_code);

    expect(answer.status).toBe(409);
    expect(answer.body.error).toBe("NOT_A_MEMBER");
    expect(await people(ana, group.id)).toEqual(["Ana"]);
    expect((await runOf(bruno, alone)).start_date).toBe(inDays(-4));
    expect((await askIfIn(ana, group.invite_code)).body).toMatchObject({
      joined: false,
      run: { subscription_id: run.subscription_id },
    });
  });

  it("names the other shared plan to someone who only asks", async () => {
    const [ana, clara, bruno] = await Promise.all(
      ["Ana", "Clara", "Bruno"].map((name) => friend(name)),
    );
    const other = await shared(clara);
    await join(bruno, other.group.invite_code);
    const { group } = await shared(ana);

    expect((await askIfIn(bruno, group.invite_code)).body).toMatchObject({
      error: "IN_ANOTHER_GROUP",
      details: { group_id: other.group.id },
    });
  });

  it("takes someone already in it to their plan, also when it is full", async () => {
    const ana = await friend("Ana");
    const { group, run } = await shared(ana);
    const bruno = await newcomer("Bruno");
    const first = await join(bruno, group.invite_code);
    for (const name of ["Clara", "Davi", "Eva"])
      await addMember(group.id, await friend(name));

    for (const [reader, own] of [
      [ana, run.subscription_id],
      [bruno, first.body.run.subscription_id],
    ] as const) {
      const again = await join(reader, group.invite_code);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({
        joined: false,
        badges_earned: [],
        run: { subscription_id: own },
      });
    }
  });

  it("gives the last place to one of two who ask at once", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana);
    for (const name of ["Bruno", "Clara", "Davi"])
      await addMember(group.id, await friend(name));
    const late = await Promise.all(["Eva", "Fabio"].map(newcomer));

    const answers = await Promise.all(
      late.map((reader) => join(reader, group.invite_code)),
    );

    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const loser = answers.findIndex(({ status }) => status === 409);
    expect(answers[loser].body.error).toBe("GROUP_FULL");
    expect(await people(ana, group.id)).toHaveLength(5);
    const theirs = await late[loser].call(
      "GET",
      `/reading-plans/me?today=${today()}`,
    );
    expect(theirs.body.active).toEqual([]);
  });

  it("tells a removed and a blocked person what it tells about an unknown link", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana);
    const [bruno, clara, davi, eva] = await Promise.all(
      ["Bruno", "Clara", "Davi", "Eva"].map((name) => friend(name)),
    );
    await addMember(group.id, bruno);
    await addMember(group.id, clara);
    await outOf(group.id, bruno, true);
    await block(clara, davi);
    await block(eva, clara);

    for (const reader of [bruno, davi, eva])
      expect(refused(await join(reader, group.invite_code))).toEqual(
        UNAVAILABLE,
      );
    expect(refused(await join(davi, "aaaaaaaaaaaaaaaa"))).toEqual(UNAVAILABLE);
    expect(await people(ana, group.id)).toEqual(["Ana", "Clara"]);
  });

  it("lets in someone blocked by a person who is no longer in it", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana);
    const clara = await friend("Clara");
    const davi = await friend("Davi");
    await addMember(group.id, clara);
    await block(clara, davi);
    await outOf(group.id, clara);
    expect((await join(davi, group.invite_code)).status).toBe(200);
  });

  it("says it is full to a blocked person too, as the open page does", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana);
    for (const name of ["Bruno", "Clara", "Davi", "Eva"])
      await addMember(group.id, await friend(name));
    const fabio = await friend("Fabio");
    await block(ana, fabio);
    expect((await join(fabio, group.invite_code)).body.error).toBe(
      "GROUP_FULL",
    );
  });

  it("takes back someone who left, with what their own plan has", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana, { start_date: today() });
    const bruno = await newcomer("Bruno");
    const { body } = await join(bruno, group.invite_code);
    const run = body.run.subscription_id;
    await finishDay(bruno, run, 1);
    await outOf(group.id, bruno);
    expect(await people(ana, group.id)).toEqual(["Ana"]);

    const again = await join(bruno, group.invite_code);

    expect(again.body).toMatchObject({
      joined: true,
      badges_earned: [],
      run: { subscription_id: run, completed_days: 1 },
    });
    expect(await people(ana, group.id)).toEqual(["Ana", "Bruno"]);
  });

  it("takes back someone who finished it alone after leaving, still finished", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana, { start_date: today() });
    const bruno = await newcomer("Bruno");
    const { body } = await join(bruno, group.invite_code);
    const run = body.run.subscription_id;
    await outOf(group.id, bruno);
    for (const day of [1, 2, 3, 4, 5, 6, 7]) await finishDay(bruno, run, day);
    expect((await runOf(bruno, run)).status).toBe("completed");

    const again = await join(bruno, group.invite_code);

    expect(again.body.run).toMatchObject({
      subscription_id: run,
      status: "completed",
      completed_days: 7,
    });
  });

  it("starts it over for someone who had stopped it", async () => {
    const { group } = await shared(await friend("Ana"), {
      start_date: today(),
    });
    const bruno = await newcomer("Bruno");
    const { body } = await join(bruno, group.invite_code);
    const stopped = body.run.subscription_id;
    await finishDay(bruno, stopped, 1);
    await stop(bruno, stopped);

    const { body: again } = await join(bruno, group.invite_code);

    expect(again.run).toMatchObject({ status: "active", completed_days: 0 });
    expect(again.run.subscription_id).not.toBe(stopped);
  });

  it("needs an account and today's date, and adds nothing without them", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana);
    const path = `/plan-groups/invitations/${group.invite_code}/join`;
    expect((await signedOut("POST", path, { today: today() })).status).toBe(
      401,
    );
    const bruno = await newcomer("Bruno");
    const wrong = await bruno.call("POST", path, { today: inDays(3) });
    expect([wrong.status, wrong.body.error]).toEqual([
      400,
      "DATE_OUT_OF_RANGE",
    ]);
    expect(await people(ana, group.id)).toEqual(["Ana"]);
  });
});
