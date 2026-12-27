import { afterEach, describe, expect, it } from "bun:test";
import { conn, forgetPeople } from "../moderation/moderation.test-helpers";
import {
  type Friend,
  finishDay,
  friend,
  groupOf,
  inDays,
  join,
  runOf,
  shared,
  startAlone,
  today,
} from "./plan-groups.test-helpers";

afterEach(forgetPeople);

const newcomer = (name: string) =>
  friend(name, { plans: false, groups: false });

const catchUp = (reader: Friend, run: string) =>
  reader.call("POST", `/reading-plans/me/${run}/catch-up`, { today: today() });

const begunDaysAgo = async (group: string, days: number) => {
  const start_date = inDays(-days);
  await conn()
    .updateTable("plan_groups")
    .set({ start_date })
    .where("id", "=", group)
    .execute();
  await conn()
    .updateTable("user_reading_plans")
    .set({ start_date })
    .where("subscription_id", "in", (eb) =>
      eb
        .selectFrom("plan_group_members")
        .select("subscription_id")
        .where("group_id", "=", group),
    )
    .execute();
};

const sharedDaysAgo = async (host: Friend, days: number) => {
  const { group, run } = await shared(host, { start_date: today() });
  await begunDaysAgo(group.id, days);
  return { group, run: run.subscription_id };
};

const missed = ({ missed_days }: { missed_days: { day_number: number }[] }) =>
  missed_days.map(({ day_number }) => day_number);

const leave = (group: string, reader: Friend) =>
  conn()
    .updateTable("plan_group_members")
    .set({ left_at: new Date() })
    .where("group_id", "=", group)
    .where("user_id", "=", reader.id)
    .execute();

describe("the days of a shared plan", () => {
  it("counts as missed only days from the one the person joined on", async () => {
    const { group, run } = await sharedDaysAgo(await friend("Ana"), 3);
    const bruno = await newcomer("Bruno");

    const { body } = await join(bruno, group.invite_code);

    expect(body.run).toMatchObject({
      day_due: 4,
      schedule: { kind: "on_track" },
      missed_days: [],
    });
    await begunDaysAgo(group.id, 5);
    await finishDay(bruno, body.run.subscription_id, 4);
    const later = await runOf(bruno, body.run.subscription_id);
    expect(later.schedule).toEqual({ kind: "behind", count: 1 });
    expect(missed(later)).toEqual([5]);
    const mine = await bruno.call("GET", `/reading-plans/me?today=${today()}`);
    expect(mine.body.active[0].schedule).toEqual({ kind: "behind", count: 1 });
    expect(run).not.toBe(body.run.subscription_id);
  });

  it("forgets the days someone had missed in the plan they read alone", async () => {
    const { group } = await sharedDaysAgo(await friend("Ana"), 3);
    const bruno = await friend("Bruno");
    const alone = await startAlone(bruno, { daysAgo: 2 });
    expect((await runOf(bruno, alone)).schedule).toEqual({
      kind: "behind",
      count: 2,
    });
    const { body } = await join(bruno, group.invite_code);
    expect(body.run.schedule).toEqual({ kind: "on_track" });
  });

  it("follows each person's own calendar", async () => {
    const ana = await friend("Ana");
    const { group, run } = await shared(ana, { start_date: today() });
    const brother = await newcomer("Bruno");
    const { body } = await join(brother, group.invite_code, inDays(1));
    expect(body.run.day_due).toBe(2);
    expect((await runOf(ana, run.subscription_id)).day_due).toBe(1);
  });

  it("says when it starts, with a day already read ahead", async () => {
    const ana = await friend("Ana");
    const { run } = await shared(ana, { start_date: inDays(2) });
    const id = run.subscription_id;
    expect(run).toMatchObject({ starts_on: inDays(2), missed_days: [] });

    await finishDay(ana, id, 1);

    expect(await runOf(ana, id)).toMatchObject({
      starts_on: inDays(2),
      completed_days: 1,
      day_due: 1,
    });
    const mine = await ana.call("GET", `/reading-plans/me?today=${today()}`);
    expect(mine.body.active[0].starts_on).toBe(inDays(2));
  });
});

describe("Catch Me Up in a shared plan", () => {
  it("is refused with two people, and leaves the dates alone", async () => {
    const ana = await friend("Ana");
    const { group, run } = await sharedDaysAgo(ana, 2);
    await join(await newcomer("Bruno"), group.invite_code);

    const { status, body } = await catchUp(ana, run);

    expect([status, body.error]).toEqual([409, "SHARED_DATES"]);
    expect(await runOf(ana, run)).toMatchObject({
      start_date: inDays(-2),
      schedule: { kind: "behind", count: 2 },
    });
    expect((await groupOf(ana, group.id)).body.start_date).toBe(inDays(-2));
  });

  it("moves the invitation too while nobody has joined", async () => {
    const ana = await friend("Ana");
    const { group, run } = await sharedDaysAgo(ana, 2);

    expect((await catchUp(ana, run)).body.start_date).toBe(today());

    const { body } = await ana.call(
      "GET",
      `/plan-groups/invitations/${group.invite_code}`,
    );
    expect(body.start_date).toBe(today());
    const { body: joined } = await join(
      await newcomer("Bruno"),
      group.invite_code,
    );
    expect(joined.run.start_date).toBe(today());
  });

  it("never leaves two people on different dates when one joins meanwhile", async () => {
    const ana = await friend("Ana");
    const { group, run } = await sharedDaysAgo(ana, 2);
    const bruno = await newcomer("Bruno");

    const [, joined] = await Promise.all([
      catchUp(ana, run),
      join(bruno, group.invite_code),
    ]);

    const dates = await Promise.all([
      runOf(ana, run),
      runOf(bruno, joined.body.run.subscription_id),
      groupOf(ana, group.id).then(({ body }) => body),
    ]);
    expect(new Set(dates.map(({ start_date }) => start_date)).size).toBe(1);
  });

  it("works again for someone who joined late and left, from the day they joined", async () => {
    const { group } = await sharedDaysAgo(await friend("Ana"), 3);
    const bruno = await newcomer("Bruno");
    const { body } = await join(bruno, group.invite_code);
    const run = body.run.subscription_id;
    await leave(group.id, bruno);
    await conn()
      .updateTable("user_reading_plans")
      .set({ start_date: inDays(-7) })
      .where("subscription_id", "=", run)
      .execute();
    for (const day of [4, 5, 6]) await finishDay(bruno, run, day);

    const { status, body: caught } = await catchUp(bruno, run);

    expect(status).toBe(200);
    expect(caught).toMatchObject({
      start_date: inDays(-6),
      day_due: 7,
      completed_days: 3,
      schedule: { kind: "on_track" },
    });
    expect((await groupOf(await friend("Eva"), group.id)).status).toBe(404);
  });
});
