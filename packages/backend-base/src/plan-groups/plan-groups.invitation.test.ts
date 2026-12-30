import { describe, expect, it, spyOn } from "bun:test";
import { conn, signedOut } from "../moderation/moderation.test-helpers";
import shared from "../shared/shared.plugin";
import { invitationCloses } from "./membership";
import {
  PLAN,
  PLAN_DAYS,
  addMember,
  finishDay,
  friend,
  inDays,
  shared as sharedPlan,
  today,
  useSharedPlans,
} from "./plan-groups.test-helpers";

useSharedPlans();

const open = (code: string, headers?: Record<string, string>) =>
  signedOut("GET", `/plan-groups/invitations/${code}`, undefined, headers);

const setFirstDay = (group: string, start_date: string) =>
  conn()
    .updateTable("plan_groups")
    .set({ start_date })
    .where("id", "=", group)
    .execute();

const GONE = {
  status: 404,
  body: {
    error: "INVITE_UNAVAILABLE",
    message: "This invitation is no longer available",
  },
};

describe("an invitation opened without an account", () => {
  it("says who invites to what, when and how many are in, and nothing else", async () => {
    const ana = await friend("Ana");
    const { group, run } = await sharedPlan(ana, { start_date: today() });
    await finishDay(ana, run.subscription_id, 1);
    await addMember(group.id, await friend("Bruno"));

    expect(await open(group.invite_code)).toEqual({
      status: 200,
      body: {
        host_first_name: "Ana",
        plan: {
          slug: PLAN,
          title: "Hope",
          duration_days: PLAN_DAYS,
          cover_style: expect.any(String),
        },
        start_date: today(),
        people: 2,
        state: "open",
      },
    });
  });

  it("is full with five people", async () => {
    const ana = await friend("Ana");
    const { group } = await sharedPlan(ana);
    for (const name of ["Bruno", "Clara", "Davi", "Eva"])
      await addMember(group.id, await friend(name));
    expect((await open(group.invite_code)).body).toMatchObject({
      people: 5,
      state: "full",
    });
  });

  it("gives no name for a host whose name the team hid", async () => {
    const ana = await friend("Ana");
    const { group } = await sharedPlan(ana);
    await conn()
      .insertInto("hidden_profiles")
      .values({ user_id: ana.id })
      .execute();
    expect((await open(group.invite_code)).body.host_first_name).toBeNull();
  });

  it("answers a replaced, an unknown and a finished one the same way", async () => {
    const ana = await friend("Ana");
    const { group } = await sharedPlan(ana);
    await ana.call("POST", `/plan-groups/${group.id}/invitation`, {
      today: today(),
    });
    const { body: now } = await ana.call(
      "GET",
      `/plan-groups/${group.id}?today=${today()}`,
    );

    expect(await open(group.invite_code)).toEqual(GONE);
    expect(await open("aaaaaaaaaaaaaaaa")).toEqual(GONE);
    expect(await open("not%00a-code")).toEqual(GONE);
    expect((await open(now.invite_code)).status).toBe(200);
    await setFirstDay(group.id, inDays(-PLAN_DAYS - 1));
    expect(await open(now.invite_code)).toEqual(GONE);
  });

  it("is gone when the plan is no longer offered", async () => {
    const ana = await friend("Ana");
    const { plan_id } = await conn()
      .insertInto("reading_plans")
      .values({
        slug: `gone-${crypto.randomUUID()}`,
        title: "Gone",
        description: "Gone",
        language_code: "en",
        duration_days: 3,
        cover_style: "hope",
        publisher_name: "Test",
        is_active: false,
      })
      .returning("plan_id")
      .executeTakeFirstOrThrow();
    const { group } = await sharedPlan(ana);
    await conn()
      .updateTable("plan_groups")
      .set({ plan_id })
      .where("id", "=", group.id)
      .execute();
    const answer = await open(group.invite_code);
    await conn().deleteFrom("plan_groups").where("id", "=", group.id).execute();
    await conn()
      .deleteFrom("reading_plans")
      .where("plan_id", "=", plan_id)
      .execute();
    expect(answer).toEqual(GONE);
  });

  it("closes at noon UTC on the day after the last date", () => {
    expect(invitationCloses("2027-01-05", 7).toISOString()).toBe(
      "2027-01-12T12:00:00.000Z",
    );
  });

  it("keeps its code out of an error report", async () => {
    const reported: string[] = [];
    const capture = spyOn(
      shared.decorator.posthog,
      "captureException",
    ).mockImplementation((_error, _id, properties) => {
      reported.push(JSON.stringify(properties));
    });
    const down = spyOn(shared.store.db, "getOrCreateConnection");
    down.mockImplementation(() => {
      throw new Error("no database");
    });
    try {
      await open("abcdefghijkmnpqr");
    } finally {
      down.mockRestore();
      capture.mockRestore();
    }
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain("/plan-groups/invitations/:code");
    expect(reported[0]).not.toContain("abcdefghijkmnpqr");
  });

  it("is limited by address", async () => {
    const from = async (address: string) =>
      (await open("aaaaaaaaaaaaaaaa", { "x-forwarded-for": address })).status;
    const answers = [];
    for (let i = 0; i < 130; i++) answers.push(await from("203.0.113.7"));
    expect(answers.at(0)).toBe(404);
    expect(answers.at(-1)).toBe(429);
    expect(await from("203.0.113.8")).toBe(404);
  });
});

describe("an invitation between two languages", () => {
  it("names the plan in each reader's language", async () => {
    const ana = await friend("Ana");
    const { group, run } = await sharedPlan(ana, { start_date: today() });
    expect(run.title).toBe("Hope");

    const seen = await signedOut(
      "GET",
      `/plan-groups/invitations/${group.invite_code}?lang=es`,
    );
    expect(seen.body.plan.title).toBe("Esperanza");

    const eva = await friend("Eva");
    const joined = await eva.call(
      "POST",
      `/plan-groups/invitations/${group.invite_code}/join?lang=es`,
      { today: today() },
    );
    expect(joined.body.run.title).toBe("Esperanza");
    expect((await open(group.invite_code)).body.plan.title).toBe("Hope");
  });

  it("starts a shared plan under its Spanish name", async () => {
    const eva = await friend("Eva");
    const { body } = await eva.call("POST", "/plan-groups?lang=es", {
      slug: PLAN,
      start_date: today(),
      today: today(),
    });
    expect(body.run.title).toBe("Esperanza");
  });
});
