import { describe, expect, it } from "bun:test";
import { FEATURE_FLAGS } from "../feature-flags/feature-flags.registry";
import { pinFlag } from "../feature-flags/feature-flags.test-helpers";
import { conn, signedOut } from "../moderation/moderation.test-helpers";
import {
  PLAN,
  PLAN_DAYS,
  addMember,
  finishDay,
  friend,
  groupOf,
  groupsOf,
  inDays,
  runOf,
  share,
  shared,
  startAlone,
  today,
  useSharedPlans,
} from "./plan-groups.test-helpers";

useSharedPlans();

const invite = (reader: Awaited<ReturnType<typeof friend>>, run: string) =>
  reader.call("POST", `/plan-groups/runs/${run}`, { today: today() });

const replaceLink = (
  reader: Awaited<ReturnType<typeof friend>>,
  group: string,
) =>
  reader.call("POST", `/plan-groups/${group}/invitation`, { today: today() });

describe("starting a plan with friends", () => {
  it("starts on the day picked, with the reader as host and alone in it", async () => {
    const ana = await friend("Ana");
    const { status, body } = await share(ana, { start_date: inDays(1) });

    expect(status).toBe(200);
    expect(body.group).toMatchObject({
      slug: PLAN,
      start_date: inDays(1),
      host_id: ana.id,
      invite_code: expect.stringMatching(/^[a-km-np-z2-9]{16}$/),
      people: [{ id: ana.id, first_name: "Ana", host: true }],
    });
    expect(body.run).toMatchObject({
      slug: PLAN,
      status: "active",
      start_date: inDays(1),
      day_due: 1,
      missed_days: [],
    });
    expect(body.badges_earned).toEqual([{ kind: "plan_started", level: 1 }]);
    const mine = await ana.call("GET", `/reading-plans/me?today=${today()}`);
    expect(mine.body.active).toHaveLength(1);
  });

  it("takes any first day from today to 14 days ahead, and no other", async () => {
    for (const [start_date, status] of [
      [inDays(-1), 400],
      [inDays(15), 400],
      ["2026-02-30", 400],
      [inDays(0), 200],
    ] as const) {
      const reader = await friend("Ana");
      const answer = await share(reader, { start_date });
      expect([start_date, answer.status]).toEqual([start_date, status]);
      if (status === 400) {
        expect(answer.body.error).toBe("START_DATE_OUT_OF_RANGE");
        expect(await groupsOf(reader.id)).toEqual([]);
      }
    }
    const last = await friend("Ana");
    expect((await share(last, { start_date: inDays(14) })).status).toBe(200);
  });

  it("is refused where the date is wrong, and leaves nothing behind", async () => {
    const ana = await friend("Ana");
    const answer = await share(ana, {
      today: inDays(3),
      start_date: inDays(3),
    });
    expect([answer.status, answer.body.error]).toEqual([
      400,
      "DATE_OUT_OF_RANGE",
    ]);
    expect(await groupsOf(ana.id)).toEqual([]);
  });

  it("is one shared plan when asked twice at once", async () => {
    const ana = await friend("Ana");
    const answers = await Promise.all([share(ana), share(ana)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(await groupsOf(ana.id)).toHaveLength(1);
  });

  it("is refused with either flag off, and leaves nothing behind", async () => {
    for (const flags of [{ plans: false }, { groups: false }]) {
      const ana = await friend("Ana", flags);
      const answer = await share(ana);
      expect(answer.status).toBe(403);
      expect(answer.body.error).toBe("FEATURE_DISABLED");
      expect(await groupsOf(ana.id)).toEqual([]);
      const mine = await ana.call("GET", `/reading-plans/me?today=${today()}`);
      expect(mine.body.active).toEqual([]);
    }
  });

  it("sends a reader who already follows the plan to it", async () => {
    const ana = await friend("Ana");
    const run = await startAlone(ana);
    const answer = await share(ana);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({
      error: "PLAN_ALREADY_ACTIVE",
      details: { subscription_id: run },
    });
    expect(await groupsOf(ana.id)).toEqual([]);
  });

  it("answers 404 for a plan that is not there and 401 signed out", async () => {
    const ana = await friend("Ana");
    expect((await share(ana, { slug: "no-such-plan" })).status).toBe(404);
    const body = { slug: PLAN, start_date: inDays(1), today: today() };
    expect((await signedOut("POST", "/plan-groups", body)).status).toBe(401);
  });
});

describe("inviting to a plan already running", () => {
  it("keeps its dates and what was read", async () => {
    const ana = await friend("Ana");
    const run = await startAlone(ana, { daysAgo: 2 });
    await finishDay(ana, run, 1);
    await finishDay(ana, run, 2);
    const before = await runOf(ana, run);

    const { status, body } = await invite(ana, run);

    expect(status).toBe(200);
    expect(body.start_date).toBe(inDays(-2));
    expect(body.host_id).toBe(ana.id);
    expect(body.invite_code).toHaveLength(16);
    const after = await runOf(ana, run);
    expect(before.completed_days).toBe(2);
    expect(after.days).toEqual(before.days);
    expect(after.start_date).toBe(before.start_date);
  });

  it("is refused with either flag off", async () => {
    for (const flag of [
      FEATURE_FLAGS.READING_PLANS,
      FEATURE_FLAGS.PLAN_GROUPS,
    ]) {
      const ana = await friend("Ana");
      const run = await startAlone(ana);
      await pinFlag(conn(), flag, ana.id, false);
      const answer = await invite(ana, run);
      expect([answer.status, answer.body.error]).toEqual([
        403,
        "FEATURE_DISABLED",
      ]);
      expect(await groupsOf(ana.id)).toEqual([]);
    }
  });

  it("is refused once the reader has finished it", async () => {
    const ana = await friend("Ana");
    const run = await startAlone(ana);
    for (let day = 1; day <= PLAN_DAYS; day++) await finishDay(ana, run, day);
    const answer = await invite(ana, run);
    expect([answer.status, answer.body.error]).toEqual([409, "RUN_COMPLETED"]);
    expect(await groupsOf(ana.id)).toEqual([]);
  });

  it("opens one shared plan when asked twice at once", async () => {
    const ana = await friend("Ana");
    const run = await startAlone(ana);
    const answers = await Promise.all([invite(ana, run), invite(ana, run)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(await groupsOf(ana.id)).toHaveLength(1);
  });

  it("answers with the group a shared plan already has", async () => {
    const ana = await friend("Ana");
    const { group, run } = await shared(ana);
    const answer = await invite(ana, run.subscription_id);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({
      error: "ALREADY_SHARED",
      details: { group_id: group.id },
    });
    expect(await groupsOf(ana.id)).toHaveLength(1);
  });

  it("goes until the last date, that day included", async () => {
    const ana = await friend("Ana");
    const over = await startAlone(ana, { daysAgo: PLAN_DAYS });
    const answer = await invite(ana, over);
    expect([answer.status, answer.body.error]).toEqual([409, "PLAN_OVER"]);
    expect(await groupsOf(ana.id)).toEqual([]);

    const bia = await friend("Bia");
    const lastDay = await startAlone(bia, { daysAgo: PLAN_DAYS - 1 });
    expect((await invite(bia, lastDay)).status).toBe(200);
  });

  it("is only for the reader's own plan", async () => {
    const ana = await friend("Ana");
    const run = await startAlone(ana);
    const eve = await friend("Eve");
    expect((await invite(eve, run)).status).toBe(404);
  });
});

describe("the invitation's link", () => {
  it("is replaced by the host, also with the flag off by then", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana);
    await conn()
      .deleteFrom("feature_flag_overrides")
      .where("user_id", "=", ana.id)
      .execute();

    const { status, body } = await replaceLink(ana, group.id);

    expect(status).toBe(200);
    expect(body.invite_code).toHaveLength(16);
    expect(body.invite_code).not.toBe(group.invite_code);
    const [row] = await groupsOf(ana.id);
    expect(row.invite_code).toBe(body.invite_code);
  });

  it("is given to the host only, and only they replace it", async () => {
    const ana = await friend("Ana");
    const bruno = await friend("Bruno");
    const eve = await friend("Eve");
    const { group } = await shared(ana);
    await addMember(group.id, bruno);

    expect((await groupOf(ana, group.id)).body.invite_code).toBe(
      group.invite_code,
    );
    expect((await groupOf(bruno, group.id)).body.invite_code).toBeNull();
    const refused = await replaceLink(bruno, group.id);
    expect([refused.status, refused.body.error]).toEqual([403, "NOT_THE_HOST"]);
    expect((await replaceLink(eve, group.id)).status).toBe(404);
    const [row] = await groupsOf(ana.id);
    expect(row.invite_code).toBe(group.invite_code);
  });

  it("is gone after the last date and with five people", async () => {
    const ana = await friend("Ana");
    const { group } = await shared(ana, { start_date: today() });
    const code = async (on: string) =>
      (await groupOf(ana, group.id, on)).body.invite_code;
    await conn()
      .updateTable("plan_groups")
      .set({ start_date: inDays(-PLAN_DAYS) })
      .where("id", "=", group.id)
      .execute();
    expect(await code(today())).toBeNull();
    const refused = await replaceLink(ana, group.id);
    expect([refused.status, refused.body.error]).toEqual([409, "PLAN_OVER"]);

    await conn()
      .updateTable("plan_groups")
      .set({ start_date: inDays(1 - PLAN_DAYS) })
      .where("id", "=", group.id)
      .execute();
    expect(await code(today())).toBe(group.invite_code);
    for (const name of ["Bruno", "Clara", "Davi", "Eva"])
      await addMember(group.id, await friend(name));
    expect(await code(today())).toBeNull();
  });
});
