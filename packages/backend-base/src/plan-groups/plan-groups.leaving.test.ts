import { describe, expect, it } from "bun:test";
import {
  PASSWORD,
  commentsBy,
  conn,
  itemsAbout,
} from "../moderation/moderation.test-helpers";
import {
  type Friend,
  PLAN_DAYS,
  finishDay,
  friend,
  groupOf,
  groupsOf,
  inDays,
  join,
  leave,
  runOf,
  shared,
  stop,
  talking,
  today,
  together,
  useSharedPlans,
} from "./plan-groups.test-helpers";

useSharedPlans();

const remove = (host: Friend, group: string, person: Friend) =>
  host.call(
    "DELETE",
    `/plan-groups/${group}/members/${person.id}?today=${today()}`,
  );

const removalSeen = (reader: Friend, group: string, delete_comments = false) =>
  reader.call("POST", `/plan-groups/removals/${group}`, { delete_comments });

const say = async (reader: Friend, group: string, text: string, day = 1) => {
  const { status, body } = await reader.call(
    "POST",
    `/plan-groups/${group}/days/${day}/comments`,
    { text },
  );
  if (status !== 200) throw new Error(JSON.stringify(body));
  return body.id as string;
};

const texts = async (reader: Friend, group: string, day = 1) =>
  (
    await reader.call("GET", `/plan-groups/${group}/days/${day}/comments`)
  ).body.comments.map(({ text }: { text: string }) => text);

const names = async (reader: Friend, group: string) =>
  (await groupOf(reader, group)).body.people.map(
    ({ first_name, host }: { first_name: string; host: boolean }) =>
      host ? `${first_name} (host)` : first_name,
  );

type InTransaction = (trx: ReturnType<typeof conn>) => Promise<unknown>;

const theGroup =
  (id: string): InTransaction =>
  (trx) =>
    trx
      .selectFrom("plan_groups")
      .select("id")
      .where("id", "=", id)
      .forUpdate()
      .execute();

const whileHeld = async <Answer>(
  hold: InTransaction,
  act: () => Promise<Answer>,
  then: InTransaction = async () => {},
) => {
  let answered = false;
  let acting: Promise<Answer> | undefined;
  await conn()
    .transaction()
    .execute(async (trx) => {
      await hold(trx);
      acting = act().finally(() => {
        answered = true;
      });
      await Bun.sleep(300);
      expect(answered).toBe(false);
      await then(trx);
    });
  return acting as Promise<Answer>;
};

describe("leaving a shared plan", () => {
  it("keeps the reader's own plan and their comments for the others", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    for (const day of [1, 2, 3, 4])
      await finishDay(bruno.reader, bruno.run, day);
    await say(bruno.reader, group.id, "From Bruno");

    expect((await leave(bruno.reader, group.id)).status).toBe(200);

    expect(await runOf(bruno.reader, bruno.run)).toMatchObject({
      group_id: null,
      removed_from: null,
      status: "active",
      start_date: today(),
      completed_days: 4,
    });
    expect((await groupOf(bruno.reader, group.id)).status).toBe(404);
    expect(await names(ana.reader, group.id)).toEqual(["Ana (host)"]);
    expect(await texts(ana.reader, group.id)).toEqual(["From Bruno"]);
    expect(
      (await join(bruno.reader, group.invite_code)).body.run,
    ).toMatchObject({ subscription_id: bruno.run, completed_days: 4 });
  });

  it("deletes every comment of the person, and no other, when they choose it", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    const reported = await say(bruno.reader, group.id, "One");
    await say(bruno.reader, group.id, "Two", 2);
    await say(ana.reader, group.id, "From Ana");
    await ana.reader.call("POST", `/comments/${reported}/reports`, {
      reason: "insult",
    });

    await leave(bruno.reader, group.id, true);

    expect(await commentsBy(bruno.reader.id)).toEqual([]);
    expect(await texts(ana.reader, group.id)).toEqual(["From Ana"]);
    const [item] = await itemsAbout(bruno.reader.id);
    expect(item).toMatchObject({ body: "One", comment_id: null });
    expect(item.comment_gone_at).toBeInstanceOf(Date);
  });

  it("makes the one who joined first the host, with a new link", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
    const [bruno, clara] = others;

    await leave(ana.reader, group.id);

    const { body } = await groupOf(bruno.reader, group.id);
    expect(body.host_id).toBe(bruno.reader.id);
    expect(body.invite_code).not.toBe(group.invite_code);
    const eva = await friend("Eva");
    expect((await join(eva, group.invite_code)).status).toBe(404);
    expect((await join(eva, body.invite_code)).status).toBe(200);
    expect((await remove(bruno.reader, group.id, clara.reader)).status).toBe(
      200,
    );
    expect(await names(bruno.reader, group.id)).toEqual([
      "Bruno (host)",
      "Eva",
    ]);
  });

  it("keeps the link when someone who is not the host leaves", async () => {
    const { group, ana, others } = await together("Bruno");
    await leave(others[0].reader, group.id);
    const { body } = await groupOf(ana.reader, group.id);
    expect(body.invite_code).toBe(group.invite_code);
  });

  it("erases the shared plan and what was written when the last one leaves", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await say(bruno.reader, group.id, "From Bruno");
    await leave(bruno.reader, group.id);

    await leave(ana.reader, group.id);

    expect(await groupsOf(ana.reader.id)).toEqual([]);
    expect(await commentsBy(bruno.reader.id)).toEqual([]);
    expect((await runOf(ana.reader, ana.run)).group_id).toBeNull();
    expect((await join(bruno.reader, group.invite_code)).status).toBe(404);
  });

  it("happens with Stop This Plan too, and the comments stay", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await say(bruno.reader, group.id, "From Bruno");

    expect((await stop(bruno.reader, bruno.run)).status).toBe(200);

    expect(await names(ana.reader, group.id)).toEqual(["Ana (host)"]);
    expect(await texts(ana.reader, group.id)).toEqual(["From Bruno"]);
    const { body } = await bruno.reader.call(
      "GET",
      `/reading-plans/me?today=${today()}`,
    );
    expect(body.active).toEqual([]);
  });

  it("deletes the comments with Stop This Plan when they choose it", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await say(bruno.reader, group.id, "From Bruno");
    await say(ana.reader, group.id, "From Ana");
    await stop(bruno.reader, bruno.run, "&delete_comments=true");
    expect(await commentsBy(bruno.reader.id)).toEqual([]);
    expect(await texts(ana.reader, group.id)).toEqual(["From Ana"]);
  });

  it("hands over to who has been in it longest, not counting a time before", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
    const [bruno, clara] = others;
    await leave(bruno.reader, group.id);
    await join(bruno.reader, group.invite_code);
    await leave(ana.reader, group.id);
    expect(await names(clara.reader, group.id)).toEqual([
      "Clara (host)",
      "Bruno",
    ]);
  });

  it("works for someone who has finished it", async () => {
    const { group, others } = await together("Bruno");
    const [bruno] = others;
    for (let day = 1; day <= PLAN_DAYS; day++)
      await finishDay(bruno.reader, bruno.run, day);
    expect((await leave(bruno.reader, group.id)).status).toBe(200);
    expect(await runOf(bruno.reader, bruno.run)).toMatchObject({
      status: "completed",
      group_id: null,
    });
  });

  it("leaves one host when everyone leaves at once", async () => {
    const { group, ana, others } = await together("Bruno", "Clara", "Davi");
    const [bruno, clara, davi] = others;
    const answers = await Promise.all(
      [ana, bruno, clara].map(({ reader }) => leave(reader, group.id)),
    );
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(await names(davi.reader, group.id)).toEqual(["Davi (host)"]);
  });

  it("offers Catch Me Up again to who left with missed days", async () => {
    const { group, others } = await together("Bruno");
    const [bruno] = others;
    await leave(bruno.reader, group.id);
    await conn()
      .updateTable("user_reading_plans")
      .set({ start_date: inDays(-2) })
      .where("subscription_id", "=", bruno.run)
      .execute();
    const { status } = await bruno.reader.call(
      "POST",
      `/reading-plans/me/${bruno.run}/catch-up`,
      { today: today() },
    );
    expect(status).toBe(200);
  });
});

describe("removing a person", () => {
  it("leaves them the plan alone, tells them once, and keeps them out", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await finishDay(bruno.reader, bruno.run, 1);

    const { status, body } = await remove(ana.reader, group.id, bruno.reader);

    expect(status).toBe(200);
    expect(body.people).toHaveLength(1);
    expect(await runOf(bruno.reader, bruno.run)).toMatchObject({
      group_id: null,
      removed_from: group.id,
      completed_days: 1,
    });
    expect((await groupOf(bruno.reader, group.id)).status).toBe(404);
    expect((await join(bruno.reader, group.invite_code)).body.error).toBe(
      "INVITE_UNAVAILABLE",
    );

    expect((await removalSeen(bruno.reader, group.id)).status).toBe(200);
    expect((await runOf(bruno.reader, bruno.run)).removed_from).toBeNull();
    expect((await removalSeen(bruno.reader, group.id)).status).toBe(404);
  });

  it("deletes what they wrote also when they had said on another phone that it stays", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
    const [bruno, clara] = others;
    await say(bruno.reader, group.id, "From Bruno");
    await say(clara.reader, group.id, "From Clara");
    await remove(ana.reader, group.id, bruno.reader);
    await removalSeen(bruno.reader, group.id);
    await leave(clara.reader, group.id);
    expect(await texts(ana.reader, group.id)).toHaveLength(2);

    const answers = await Promise.all([
      removalSeen(bruno.reader, group.id, true),
      leave(clara.reader, group.id, true),
    ]);

    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    expect(await texts(ana.reader, group.id)).toEqual([]);
    expect(await names(ana.reader, group.id)).toEqual(["Ana (host)"]);
  });

  it("deletes nothing for someone who was never in it", async () => {
    const { group, ana } = await together("Bruno");
    await say(ana.reader, group.id, "From Ana");
    const eva = await friend("Eva");
    for (const ask of [leave, removalSeen])
      expect((await ask(eva, group.id, true)).status).toBe(404);
    expect((await removalSeen(ana.reader, group.id, true)).status).toBe(404);
    expect(await texts(ana.reader, group.id)).toEqual(["From Ana"]);
  });

  it("lets the removed person delete what they wrote", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await say(bruno.reader, group.id, "From Bruno");
    await remove(ana.reader, group.id, bruno.reader);
    expect(await texts(ana.reader, group.id)).toEqual(["From Bruno"]);

    await removalSeen(bruno.reader, group.id, true);

    expect(await texts(ana.reader, group.id)).toEqual([]);
  });

  it("does not say so while they read it in another shared plan", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await remove(ana.reader, group.id, bruno.reader);
    const other = await shared(await friend("Clara"), { start_date: today() });
    await join(bruno.reader, other.group.invite_code);
    expect(await runOf(bruno.reader, bruno.run)).toMatchObject({
      group_id: other.group.id,
      removed_from: null,
    });
  });

  it("waits for a shared plan that is being erased", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await remove(ana.reader, group.id, bruno.reader);
    const answer = await whileHeld(
      theGroup(group.id),
      () => removalSeen(bruno.reader, group.id, true),
      (trx) =>
        trx.deleteFrom("plan_groups").where("id", "=", group.id).execute(),
    );
    expect(answer.status).toBe(404);
  });

  it("is only for the host, and only for someone who is in it", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
    const [bruno, clara] = others;
    const refused = await remove(bruno.reader, group.id, clara.reader);
    expect([refused.status, refused.body.error]).toEqual([403, "NOT_THE_HOST"]);
    expect((await remove(ana.reader, group.id, ana.reader)).status).toBe(404);
    const eva = await friend("Eva");
    expect((await remove(ana.reader, group.id, eva)).status).toBe(404);
    expect((await remove(eva, group.id, clara.reader)).status).toBe(404);
    expect(await names(ana.reader, group.id)).toEqual([
      "Ana (host)",
      "Bruno",
      "Clara",
    ]);
  });

  it("says nothing to someone who left on their own", async () => {
    const { group, others } = await together("Bruno");
    const [bruno] = others;
    await leave(bruno.reader, group.id);
    expect((await runOf(bruno.reader, bruno.run)).removed_from).toBeNull();
    expect((await removalSeen(bruno.reader, group.id)).status).toBe(404);
  });

  it("says nothing of a block between the two", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await ana.reader.call("PUT", `/people/${bruno.reader.id}/block`);
    await remove(ana.reader, group.id, bruno.reader);
    const run = await runOf(bruno.reader, bruno.run);
    expect(JSON.stringify(run)).not.toContain("block");
    expect(run.removed_from).toBe(group.id);
  });

  it("does not cross with staff stopping from commenting the person whose words go", async () => {
    const { group, others } = await together("Bruno");
    const [{ reader }] = others;
    const [first, last] = [
      await say(reader, group.id, "One"),
      await say(reader, group.id, "Two"),
    ].sort();
    const own = (trx: ReturnType<typeof conn>, id: string) =>
      trx
        .updateTable("comments")
        .set({ state: "unsent" })
        .where("id", "=", id)
        .execute();
    const { status } = await whileHeld(
      async (trx) => {
        await trx
          .selectFrom("user")
          .select("id")
          .where("id", "=", reader.id)
          .forNoKeyUpdate()
          .execute();
        await own(trx, last);
      },
      () => leave(reader, group.id, true),
      (trx) => own(trx, first),
    );
    expect(status).toBe(200);
    expect(await commentsBy(reader.id)).toEqual([]);
  });

  it("does not cross with a comment that person is sending", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    const sending = Array.from({ length: 5 }, (_, index) =>
      bruno.reader.call("POST", `/plan-groups/${group.id}/days/1/comments`, {
        text: `Words ${index}`,
      }),
    );
    const [removed, ...sent] = await Promise.all([
      remove(ana.reader, group.id, bruno.reader),
      ...sending,
    ]);
    expect(removed.status).toBe(200);
    for (const { status } of sent) expect([200, 404]).toContain(status);
    await removalSeen(bruno.reader, group.id, true);
    expect(await commentsBy(bruno.reader.id)).toEqual([]);
  });
});

describe("deleting an account", () => {
  const deleteAccount = (reader: Friend) =>
    reader.call("DELETE", "/auth/account", { password: PASSWORD });

  it("takes the host out with everything of theirs and makes another the host", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
    const [bruno] = others;
    await talking(bruno.reader, true);
    await finishDay(ana.reader, ana.run, 1);
    await finishDay(bruno.reader, bruno.run, 1);
    await say(ana.reader, group.id, "From Ana");
    await say(bruno.reader, group.id, "From Bruno");

    expect((await deleteAccount(ana.reader)).status).toBe(200);

    const { body } = await groupOf(bruno.reader, group.id);
    expect(body.host_id).toBe(bruno.reader.id);
    expect(body.invite_code).not.toBe(group.invite_code);
    expect(JSON.stringify(body)).not.toContain("Ana");
    expect(await names(bruno.reader, group.id)).toEqual([
      "Bruno (host)",
      "Clara",
    ]);
    expect(await texts(bruno.reader, group.id)).toEqual(["From Bruno"]);
    expect(await commentsBy(ana.reader.id)).toEqual([]);
    expect(await runOf(bruno.reader, bruno.run)).toMatchObject({
      group_id: group.id,
      completed_days: 1,
    });
  });

  it("erases a shared plan with nobody left in it", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await say(bruno.reader, group.id, "From Bruno");
    await leave(bruno.reader, group.id);

    expect((await deleteAccount(ana.reader)).status).toBe(200);

    expect(await groupsOf(ana.reader.id)).toEqual([]);
    expect(await commentsBy(bruno.reader.id)).toEqual([]);
  });

  it("takes with it what was written in a shared plan already left", async () => {
    const { group, ana, others } = await together("Bruno");
    const [bruno] = others;
    await say(bruno.reader, group.id, "From Bruno");
    await leave(bruno.reader, group.id);
    expect((await deleteAccount(bruno.reader)).status).toBe(200);
    expect(await texts(ana.reader, group.id)).toEqual([]);
  });

  it("waits for a shared plan already left that is being changed", async () => {
    const { group, others } = await together("Bruno");
    const [bruno] = others;
    await leave(bruno.reader, group.id);
    const { status } = await whileHeld(theGroup(group.id), () =>
      deleteAccount(bruno.reader),
    );
    expect(status).toBe(200);
  });

  it("leaves one host when the host and the next one go at once", async () => {
    const { group, ana, others } = await together("Bruno", "Clara");
    const [bruno, clara] = others;
    const answers = await Promise.all([
      deleteAccount(ana.reader),
      deleteAccount(bruno.reader),
      leave(clara.reader, group.id, true),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    const left = await conn()
      .selectFrom("plan_groups")
      .select("id")
      .where("id", "=", group.id)
      .execute();
    expect(left).toEqual([]);
  });
});
