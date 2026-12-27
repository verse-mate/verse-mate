import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { sql } from "database";
import { Elysia } from "elysia";
import shared from "../shared/shared.plugin";
import type { CheckResult } from "./check/comment-check";
import { CommentCheck } from "./check/comment-check";
import { setCommentAudience } from "./comments/comment-audience";
import { CommentsService } from "./comments/comments.service";
import { DecisionsService } from "./items/decisions.service";
import { Refusal } from "./moderation.errors";
import { moderationJobs } from "./moderation.jobs";
import {
  PASSWORD,
  agree,
  answering,
  commentRow,
  conn,
  conversationOf,
  forgetPeople,
  itemsAbout,
  published,
  recordedJobs,
  seenBy,
  signedIn,
  somewhere,
} from "./moderation.test-helpers";
import { BlocksService } from "./people/blocks.service";
import { ReportsService } from "./reports/reports.service";

const { db, cache } = shared.store;
let spies: { mockRestore(): void }[] = [];

beforeEach(() => {
  const { jobs } = recordedJobs();
  spies = (["checkAgain", "checkReport", "tellTeam"] as const).map((name) =>
    spyOn(moderationJobs, name).mockImplementation(jobs[name]),
  );
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  setCommentAudience();
  await forgetPeople();
});

async function group() {
  const [grace, ana, bruno, clara] = await Promise.all([
    signedIn({ firstName: "Grace", lastName: "Lee", is_admin: true }),
    signedIn({ firstName: "Ana", lastName: "Ribeiro" }),
    signedIn({ firstName: "Bruno", lastName: "Costa" }),
    signedIn({ firstName: "Clara" }),
  ]);
  await Promise.all([ana, bruno, clara].map(({ id }) => agree(id)));
  conversationOf(ana, bruno, clara);
  return { grace, ana, bruno, clara };
}

type Someone = Awaited<ReturnType<typeof signedIn>>;

const sends = async (who: Someone, words: string, answer: CheckResult) =>
  new CommentsService(db, cache, { check: answering(answer).check })
    .send(who.id, words, await somewhere())
    .catch(() => {});

const leaves = async (who: Someone) =>
  (await who.call("DELETE", "/auth/account", { password: PASSWORD })).status;

const refusedFor = (rule: "insult" | "minors"): CheckResult => ({
  outcome: "refuse",
  rule,
  language: "en",
});

const LEFT_BEHIND = [
  ["comments", "author_id"],
  ["moderation_items", "subject_id"],
  ["moderation_reports", "reporter_id"],
  ["user_blocks", "blocker_id"],
  ["user_blocks", "blocked_id"],
  ["terms_agreements", "user_id"],
  ["comment_stops", "user_id"],
  ["hidden_profiles", "user_id"],
];
const NOTHING = LEFT_BEHIND.map(() => 0);

async function leftOf(who: { id: string }) {
  const counts = await Promise.all(
    LEFT_BEHIND.map(async ([table, column]) => {
      const { rows } = await sql<{ left: number }>`
        select count(*)::int as left from ${sql.table(table)}
        where ${sql.ref(column)} = ${who.id}
      `.execute(conn());
      return rows[0].left;
    }),
  );
  return counts;
}

describe("deleting an account", () => {
  it("takes everything the person wrote, sent, blocked or was stopped for", async () => {
    const { grace, ana, bruno, clara } = await group();
    const hers = await published(ana);
    await sends(ana, "You idiot", refusedFor("insult"));
    const his = await published(bruno);
    await ana.call("POST", `/comments/${his}/reports`, {
      reason: "insult",
      note: "unkind",
    });
    await ana.call("PUT", `/people/${bruno.id}/block`);
    await bruno.call("PUT", `/people/${ana.id}/block`);
    await conn()
      .insertInto("comment_stops")
      .values({ user_id: ana.id, stopped_by: grace.id, reason: "insults" })
      .execute();
    await conn()
      .insertInto("hidden_profiles")
      .values({ user_id: ana.id, hidden_by: grace.id })
      .execute();
    expect(await leftOf(ana)).not.toContain(0);

    expect(await leaves(ana)).toBe(200);

    expect(await leftOf(ana)).toEqual(NOTHING);
    expect(await seenBy(clara)).toEqual([his]);
    expect(await commentRow(hers)).toBeUndefined();
  });

  it("leaves an item its effect, without the note of who reported it", async () => {
    const { grace, ana, bruno, clara } = await group();
    const comment = await published(bruno);
    const reports = new ReportsService(db, cache, {
      check: answering(refusedFor("insult")).check,
    });
    await reports.reportComment(ana.id, comment, {
      reason: "worried",
      note: "unkind",
    });
    const [{ id }] = await itemsAbout(bruno.id);
    await reports.checkReported(id);

    await leaves(ana);

    expect(await seenBy(clara)).toEqual([]);
    expect(await new DecisionsService(db).show(id, grace.id)).toMatchObject({
      urgent: true,
      asks_wrote: true,
      hidden_by_check: true,
      reports: [],
      decisions: [],
    });
  });

  it("keeps an item about a minor with its words, its reports, and the name and email", async () => {
    const { grace, ana, bruno } = await group();
    await sends(bruno, "words about a minor", refusedFor("minors"));
    const [refused] = await itemsAbout(bruno.id);
    const comment = await published(bruno, "more words");
    const reports = new ReportsService(db, cache, {
      check: answering(refusedFor("minors")).check,
    });
    await reports.reportComment(ana.id, comment, {
      reason: "sexual",
      note: "a child",
    });
    const reported = (await itemsAbout(bruno.id)).slice(-1)[0];
    await reports.checkReported(reported.id);

    expect(await leaves(bruno)).toBe(200);

    expect(await leftOf(bruno)).toEqual(NOTHING);
    const service = new DecisionsService(db);
    const kept = await service.show(refused.id, grace.id);
    expect(kept).toMatchObject({
      body: "words about a minor",
      covered: true,
      comment_gone_at: expect.any(String),
      person: { id: null, name: "Bruno Costa", email: bruno.email },
      choices: ["keep_refused"],
      can_stop: false,
    });
    expect(await service.show(reported.id, grace.id)).toMatchObject({
      body: "more words",
      person: { email: bruno.email },
      reports: [{ reason: "sexual", note: "a child" }],
    });
    expect(
      (
        await service.decide(refused.id, grace.id, {
          state: kept.state,
          decision: "keep_refused",
        })
      ).applied,
    ).toBe(true);
    expect(
      (await service.decided({ search: bruno.email })).items.map(
        ({ id }) => id,
      ),
    ).toEqual([refused.id]);
  });
});

const answersWith = (refusal: Refusal) =>
  new Elysia()
    .use(shared)
    .get("/comments", () => {
      throw refusal;
    })
    .handle(new Request("http://localhost/comments"));

describe("at the same moment as a deletion", () => {
  it("a report and a decision end without an error, and leave nothing of who left", async () => {
    const { grace, ana, bruno, clara } = await group();
    const comment = await published(bruno, "words");
    await ana.call("POST", `/comments/${comment}/reports`, {
      reason: "insult",
    });
    const [{ id }] = await itemsAbout(bruno.id);
    const { state } = await new DecisionsService(db).show(id, grace.id);

    const [reported, decided, left] = await Promise.all([
      clara.call("POST", `/comments/${comment}/reports`, { reason: "spam" }),
      grace.call("POST", `/admin/moderation/items/${id}/decisions`, {
        state,
        decision: "keep",
      }),
      leaves(bruno),
    ]);

    expect([200, 404]).toContain(reported.status);
    expect([200, 404]).toContain(decided.status);
    expect(left).toBe(200);
    expect(await leftOf(bruno)).toEqual(NOTHING);
  });

  it("a decision ends without an error, and the comment is gone", async () => {
    const { grace, ana, bruno } = await group();
    const comment = await published(bruno, "words");
    await ana.call("POST", `/comments/${comment}/reports`, {
      reason: "insult",
    });
    const [{ id }] = await itemsAbout(bruno.id);
    const { state } = await new DecisionsService(db).show(id, grace.id);

    const [decided, deleted] = await Promise.all([
      grace.call("POST", `/admin/moderation/items/${id}/decisions`, {
        state,
        decision: "keep",
      }),
      bruno.call("DELETE", `/comments/${comment}`),
    ]);

    expect([decided.status, deleted.status]).toEqual([200, 200]);
    expect(await commentRow(comment)).toBeUndefined();
    expect(await itemsAbout(bruno.id)).toMatchObject([
      { comment_id: null, comment_gone_at: expect.any(Date) },
    ]);
  });
});

describe("deleting a comment", () => {
  it("waits for the account before it takes the comment, like everything else", async () => {
    const { ana, bruno } = await group();
    const comment = await published(ana);
    const deleting = await conn()
      .transaction()
      .execute(async (trx) => {
        await trx
          .selectFrom("user")
          .select("id")
          .where("id", "=", ana.id)
          .forUpdate()
          .execute();
        const answer = new CommentsService(db, cache).remove(ana.id, comment);
        await Bun.sleep(200);
        const free = await trx
          .selectFrom("comments")
          .select("id")
          .where("id", "=", comment)
          .forUpdate()
          .noWait()
          .execute();
        expect(free).toEqual([{ id: comment }]);
        return { answer };
      });

    await deleting.answer;
    expect(await seenBy(bruno)).toEqual([]);
  });
});

const written = (arg: unknown) =>
  arg instanceof Error
    ? `${arg.stack} ${JSON.stringify(arg)}`
    : Bun.inspect(arg);

describe("what is written down elsewhere", () => {
  it("holds no words, notes, names or results, from sending to deciding", async () => {
    const { grace, ana, bruno, clara } = await group();
    let comment = "";
    const said: string[] = [];
    const listen = (...args: unknown[]) => {
      said.push(args.map(written).join(" "));
    };
    const { posthog } = shared.decorator;
    const listening = [
      ...(["log", "info", "warn", "error", "debug"] as const).map((level) =>
        spyOn(console, level).mockImplementation(listen),
      ),
      spyOn(posthog, "capture").mockImplementation(listen),
      spyOn(posthog, "captureException").mockImplementation(listen),
    ];
    const silent = new CommentCheck(() => {
      throw new Error("zebra: provider echoed the comment");
    });
    try {
      await sends(ana, "zebra insult", refusedFor("insult"));
      await new CommentsService(db, cache, { check: silent }).send(
        ana.id,
        "zebra waits",
        await somewhere(),
      );
      comment = await published(bruno, "zebra published");
      const report = `/comments/${comment}/reports`;
      await clara.call("POST", report, { reason: "insult", note: "zebra" });
      await clara.call("POST", report, { reason: "zebra", note: "zebra" });
      await clara.call("POST", report, {
        reason: "insult",
        note: "zebra ".repeat(200),
      });
      const [item] = await itemsAbout(bruno.id);
      await new ReportsService(db, cache, { check: silent }).checkReported(
        item.id,
      );
      for (let sent = 0; sent < 20; sent++)
        await cache.increment(`rate-limit:reports:${clara.id}`, 60);
      expect(
        await clara.call("POST", `/people/${bruno.id}/reports`, {
          reason: "name",
        }),
      ).toMatchObject({ status: 429, body: { error: "TOO_MANY" } });
      await answersWith(new Refusal("COMMENT_REFUSED"));
      await answersWith(new Refusal("COMMENT_HELP"));
      const broken = spyOn(BlocksService.prototype, "block").mockRejectedValue(
        new Error("the database is away"),
      );
      await ana.call("PUT", `/people/${bruno.id}/block`);
      broken.mockRestore();
      const noSuchPage = `2026-13-45T99:99:99.999Z_${item.id}`;
      for (const before of [undefined, noSuchPage])
        await grace.call("POST", "/admin/moderation/decided", {
          search: "zebra",
          before,
        });
      const shown = await grace.call(
        "GET",
        `/admin/moderation/items/${item.id}`,
      );
      for (const stop_reason of ["zebra ".repeat(200), "zebra reason"])
        await grace.call(
          "POST",
          `/admin/moderation/items/${item.id}/decisions`,
          { state: shown.body.state, decision: "remove", stop_reason },
        );
    } finally {
      for (const spy of listening) spy.mockRestore();
    }

    const all = said.join("\n");
    expect(all).toContain("COMMENT_CHECK_NO_ANSWER");
    expect(all).toContain("the database is away");
    for (const secret of [
      "zebra",
      comment,
      bruno.id,
      "insult",
      "TOO_MANY",
      "There is no such page",
      "COMMENT_REFUSED",
      "COMMENT_HELP",
      ...[ana, bruno, clara, grace].flatMap(({ email, lastName }) =>
        lastName === "Test" ? [email] : [email, lastName],
      ),
    ])
      expect(all).not.toContain(secret);
  });
});
