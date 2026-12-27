import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import shared from "../shared/shared.plugin";
import type { CheckResult } from "./check/comment-check";
import { setCommentAudience } from "./comments/comment-audience";
import { CommentsService } from "./comments/comments.service";
import { DecisionsService } from "./items/decisions.service";
import { moderationJobs } from "./moderation.jobs";
import {
  agree,
  answering,
  commentRow,
  conn,
  conversationOf,
  forgetPeople,
  itemsAbout,
  person,
  published,
  recordedJobs,
  seenBy,
  signedIn,
  signedOut,
  somewhere,
} from "./moderation.test-helpers";
import { ReportsService } from "./reports/reports.service";

const { db, cache } = shared.store;
let queued: [string, string][] = [];
let spies: { mockRestore(): void }[] = [];

beforeEach(() => {
  queued = [];
  const { jobs, queued: seen } = recordedJobs();
  queued = seen;
  spies = (["checkAgain", "checkReport", "tellTeam"] as const).map((name) =>
    spyOn(moderationJobs, name).mockImplementation(jobs[name]),
  );
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  setCommentAudience();
  await forgetPeople();
});

async function three() {
  const [ana, bruno, clara] = await Promise.all([
    signedIn({ firstName: "Ana" }),
    signedIn({ firstName: "Bruno", lastName: "Costa" }),
    signedIn({ firstName: "Clara" }),
  ]);
  return { ana, bruno, clara, ...conversationOf(ana, bruno, clara) };
}

type Reader = Awaited<ReturnType<typeof signedIn>>;

const report = (by: Reader, comment: string, reason = "insult", note = "") =>
  by.call("POST", `/comments/${comment}/reports`, { reason, note });

async function secondCheck(
  subject: { id: string },
  answer: CheckResult | CheckResult["outcome"],
) {
  const { check, read } = answering(answer);
  const [item] = (await itemsAbout(subject.id)).slice(-1);
  await new ReportsService(db, cache, { check }).checkReported(item.id);
  return read;
}

const reportsOn = (subject: { id: string }) =>
  conn()
    .selectFrom("moderation_reports")
    .select(["reporter_id", "reason", "note", "item_id"])
    .where("subject_id", "=", subject.id)
    .orderBy("created_at")
    .execute();

const decided = async (
  subject: { id: string },
  decision: "keep" | "publish" | "hide" | "no_action",
) => {
  const staff = await person({ is_admin: true });
  const service = new DecisionsService(db);
  const [item] = (await itemsAbout(subject.id)).slice(-1);
  const { state } = await service.show(item.id, staff.id);
  await service.decide(item.id, staff.id, { state, decision });
};

async function refusedAtFirst(who: { id: string }) {
  await agree(who.id);
  await new CommentsService(db, cache, { check: answering("refuse").check })
    .send(who.id, "words", await somewhere())
    .catch(() => {});
  const [{ comment_id }] = await itemsAbout(who.id);
  return comment_id as string;
}

describe("reporting a comment", () => {
  it("hides it from the reporter at once, and from everyone but its writer when the second check agrees", async () => {
    const { ana, bruno, clara } = await three();
    await published(clara, "How was your week?", { agoMs: 2000 });
    const comment = await published(bruno, "You idiot");

    expect((await report(ana, comment, "insult", " unkind ")).status).toBe(200);

    expect(await seenBy(ana)).not.toContain(comment);
    expect(await seenBy(clara)).toContain(comment);
    const [item] = await itemsAbout(bruno.id);
    expect(item).toMatchObject({
      kind: "reported_comment",
      comment_id: comment,
      body: "You idiot",
      urgent: false,
      safety: false,
      hidden_by_check: false,
    });
    expect(await reportsOn(bruno)).toEqual([
      {
        reporter_id: ana.id,
        reason: "insult",
        note: "unkind",
        item_id: item.id,
      },
    ]);
    expect(queued).toEqual([["checkReport", item.id]]);

    const read = await secondCheck(bruno, "refuse");

    expect(read).toEqual([
      { text: "You idiot", before: ["How was your week?"] },
    ]);
    expect(await seenBy(clara)).not.toContain(comment);
    expect(await seenBy(bruno)).toContain(comment);
    expect((await commentRow(comment))?.state).toBe("removed");
    expect(await itemsAbout(bruno.id)).toMatchObject([
      { hidden_by_check: true, rule: "insult" },
    ]);
    expect(queued.slice(1)).toEqual([["tellTeam", item.id]]);
  });

  it.each(["publish", "wait"] as const)(
    "leaves it for the others when the second check answers %s",
    async (answer) => {
      const { ana, bruno, clara } = await three();
      const comment = await published(bruno);

      await report(ana, comment, "spam");
      await secondCheck(bruno, answer);

      expect(await seenBy(ana)).toEqual([]);
      expect(await seenBy(clara)).toEqual([comment]);
      const [item] = await itemsAbout(bruno.id);
      expect(item).toMatchObject({ hidden_by_check: false, decided_at: null });
      expect(queued).toContainEqual(["tellTeam", item.id]);
    },
  );

  it("puts a worry first, and leaves the comment with who is worried", async () => {
    const { ana, bruno, clara } = await three();
    const comment = await published(bruno);

    expect((await report(ana, comment, "worried")).status).toBe(200);

    expect(await seenBy(ana)).toEqual([comment]);
    expect(await seenBy(clara)).toEqual([comment]);
    expect(await itemsAbout(bruno.id)).toMatchObject([
      { urgent: true, safety: true },
    ]);
  });

  it("makes the item urgent when the second check finds danger, whatever the reason", async () => {
    const { ana, bruno, clara } = await three();
    const comment = await published(bruno);

    await report(ana, comment, "other");
    await secondCheck(bruno, "help");

    expect(await itemsAbout(bruno.id)).toMatchObject([
      { urgent: true, safety: true, hidden_by_check: false },
    ]);
    expect(await seenBy(clara)).toEqual([comment]);
  });

  it("covers and hurries what the second check finds about a minor", async () => {
    const { ana, bruno } = await three();
    await report(ana, await published(bruno), "sexual");

    await secondCheck(bruno, {
      outcome: "refuse",
      rule: "minors",
      language: "pt",
    });

    expect(await itemsAbout(bruno.id)).toMatchObject([
      { urgent: true, safety: false, rule: "minors", language: "pt" },
    ]);
  });

  it.each(["keep", "publish"] as const)(
    "never hides from the others a comment staff chose to %s",
    async (decision) => {
      const { ana, bruno, clara } = await three();
      const comment =
        decision === "keep"
          ? await published(bruno)
          : await refusedAtFirst(bruno);
      if (decision === "keep") await report(ana, comment);
      await decided(bruno, decision);

      expect((await report(clara, comment)).status).toBe(200);
      await secondCheck(bruno, "refuse");

      expect(await seenBy(clara)).toEqual([]);
      expect((await commentRow(comment))?.state).toBe("published");
      const items = await itemsAbout(bruno.id);
      expect(items).toMatchObject([
        { decided_at: expect.any(Date) },
        { decided_at: null, hidden_by_check: false },
      ]);
    },
  );

  it("keeps one report per person, and one item for all of them", async () => {
    const { ana, bruno, clara } = await three();
    const comment = await published(bruno);

    await report(ana, comment, "insult");
    expect((await report(ana, comment, "spam")).status).toBe(200);
    await report(clara, comment, "worried");

    const [item, ...others] = await itemsAbout(bruno.id);
    expect(others).toEqual([]);
    expect(item).toMatchObject({ urgent: true, safety: true });
    expect(
      (await reportsOn(bruno)).map(({ reporter_id, reason }) => [
        reporter_id,
        reason,
      ]),
    ).toEqual([
      [ana.id, "insult"],
      [clara.id, "worried"],
    ]);
    expect(queued).toEqual([
      ["checkReport", item.id],
      ["tellTeam", item.id],
    ]);
  });

  it("tells the team again when a worry joins an item it was already reminded of", async () => {
    const { ana, bruno, clara } = await three();
    const daniel = await signedIn();
    conversationOf(ana, bruno, clara, daniel);
    const comment = await published(bruno);
    await report(ana, comment, "spam");
    const [{ id }] = await itemsAbout(bruno.id);
    await conn()
      .updateTable("moderation_items")
      .set({ reminded_at: new Date() })
      .where("id", "=", id)
      .execute();

    await report(clara, comment, "worried");
    await report(daniel, comment, "worried");

    const [item] = await itemsAbout(bruno.id);
    expect(item.reminded_at).toBeNull();
    expect(Number(item.urgent_at)).toBeGreaterThan(Number(item.opened_at));
    expect(queued.filter(([name]) => name === "tellTeam").length).toBe(1);
  });

  it("hurries an item it was already reminded of when the second check finds danger", async () => {
    const { ana, bruno } = await three();
    await report(ana, await published(bruno), "spam");
    await conn()
      .updateTable("moderation_items")
      .set({ reminded_at: new Date() })
      .where("subject_id", "=", bruno.id)
      .execute();

    await secondCheck(bruno, "help");

    expect(await itemsAbout(bruno.id)).toMatchObject([
      { urgent: true, urgent_at: expect.any(Date), reminded_at: null },
    ]);
  });

  it.each<[string, CheckResult["outcome"][]]>([
    ["then allows it", ["publish"]],
    ["then finds another rule", ["refuse"]],
    ["found another rule before", []],
  ])(
    "keeps what it found about a minor when the check runs twice and %s",
    async (_order, after) => {
      const { ana, bruno } = await three();
      await report(ana, await published(bruno), "sexual");
      if (!after.length) await secondCheck(bruno, "refuse");

      await secondCheck(bruno, {
        outcome: "refuse",
        rule: "minors",
        language: "pt",
      });
      for (const answer of after) await secondCheck(bruno, answer);

      expect(await itemsAbout(bruno.id)).toMatchObject([
        { rule: "minors", urgent: true, hidden_by_check: true },
      ]);
    },
  );

  it("keeps the rule it found when the check runs twice and then allows it", async () => {
    const { ana, bruno } = await three();
    await report(ana, await published(bruno));

    await secondCheck(bruno, "refuse");
    await secondCheck(bruno, "publish");

    expect(await itemsAbout(bruno.id)).toMatchObject([
      { rule: "insult", hidden_by_check: true },
    ]);
  });

  it("still says the check hid a comment when the check runs twice", async () => {
    const { ana, bruno } = await three();
    await report(ana, await published(bruno));

    await secondCheck(bruno, "refuse");
    await secondCheck(bruno, "refuse");

    expect(await itemsAbout(bruno.id)).toMatchObject([
      { hidden_by_check: true },
    ]);
  });

  it("makes one item of two reports sent at the same moment", async () => {
    const { ana, bruno, clara } = await three();
    const comment = await published(bruno);

    const sent = await Promise.all([
      report(ana, comment),
      report(clara, comment),
      report(clara, comment),
    ]);

    expect(sent.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect((await itemsAbout(bruno.id)).length).toBe(1);
    expect((await reportsOn(bruno)).length).toBe(2);
  });

  it("does nothing to an item staff decided while the second check was reading", async () => {
    const { ana, bruno, clara } = await three();
    const comment = await published(bruno);
    await report(ana, comment);
    const [item] = await itemsAbout(bruno.id);
    const service = new ReportsService(db, cache, {
      check: {
        read: async () => {
          await decided(bruno, "keep");
          return { outcome: "refuse", rule: "insult", language: "en" };
        },
      },
    });

    await service.checkReported(item.id);

    expect(await seenBy(clara)).toEqual([comment]);
    expect(queued).toEqual([["checkReport", item.id]]);
  });

  it("answers 404 for a comment the caller cannot see, or their own", async () => {
    const { ana, bruno, clara } = await three();
    const stranger = await signedIn();
    const comment = await published(bruno);
    const refused = await conn()
      .insertInto("comments")
      .values({
        ...(await somewhere()),
        author_id: clara.id,
        body: "words",
        state: "refused",
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    const answers = [
      await report(stranger, comment),
      await report(bruno, comment),
      await report(ana, refused.id),
      await report(ana, crypto.randomUUID()),
    ];

    expect(answers.map(({ status }) => status)).toEqual([404, 404, 404, 404]);
    expect(await reportsOn(bruno)).toEqual([]);
  });

  it("refuses a note over 500 characters, and a report with no reason or one it does not know", async () => {
    const { ana, bruno } = await three();
    const comment = await published(bruno);

    expect((await report(ana, comment, "insult", "a".repeat(501))).status).toBe(
      400,
    );
    expect((await report(ana, comment, "boring")).status).toBe(422);
    expect(
      (await ana.call("POST", `/comments/${comment}/reports`, {})).status,
    ).toBe(422);
    expect(
      (await report(ana, comment, "insult", "🙏".repeat(500))).status,
    ).toBe(200);
  });

  it("refuses the 21st report in a day", async () => {
    const { ana, bruno } = await three();
    const comments = await Promise.all(
      Array.from({ length: 21 }, (_, i) => published(bruno, `words ${i}`)),
    );

    const answers = [];
    for (const comment of comments) answers.push(await report(ana, comment));

    expect(answers.slice(0, 20).every(({ status }) => status === 200)).toBe(
      true,
    );
    expect(answers[20]).toMatchObject({
      status: 429,
      body: { error: "TOO_MANY" },
    });
    expect((await reportsOn(bruno)).length).toBe(20);
  });
});

describe("reporting a person", () => {
  const about = (by: Reader, of: { id: string }, reason: string, note = "") =>
    by.call("POST", `/people/${of.id}/reports`, { reason, note });

  it("reaches the team with the reason, and changes nothing on screen", async () => {
    const { ana, bruno } = await three();
    const comment = await published(bruno);

    expect((await about(ana, bruno, "picture", "a rude sign")).status).toBe(
      200,
    );

    const [item, ...others] = await itemsAbout(bruno.id);
    expect(others).toEqual([]);
    expect(item).toMatchObject({
      kind: "reported_person",
      comment_id: null,
      body: null,
      urgent: false,
    });
    expect(await reportsOn(bruno)).toMatchObject([
      { reason: "picture", note: "a rude sign" },
    ]);
    expect(await seenBy(ana)).toEqual([comment]);
    expect(queued).toEqual([["tellTeam", item.id]]);
  });

  it("joins the reports of several people, and keeps one per person and reason", async () => {
    const { ana, bruno, clara } = await three();

    await Promise.all([
      about(ana, bruno, "name"),
      about(clara, bruno, "name"),
      about(ana, bruno, "behavior"),
    ]);
    await about(ana, bruno, "name");

    expect((await itemsAbout(bruno.id)).length).toBe(1);
    expect((await reportsOn(bruno)).length).toBe(3);
    expect(queued.length).toBe(1);
  });

  it("answers 404 for someone the caller does not read with, and for themselves", async () => {
    const { ana } = await three();
    const stranger = await signedIn();

    expect((await about(ana, stranger, "name")).status).toBe(404);
    expect((await about(ana, ana, "name")).status).toBe(404);
  });
});

describe("blocking a person", () => {
  it("hides each one's comments from the other, and nobody else's", async () => {
    const { ana, bruno, clara } = await three();
    const [hers, his] = [await published(ana), await published(bruno)];

    expect((await ana.call("PUT", `/people/${bruno.id}/block`)).status).toBe(
      200,
    );
    expect((await ana.call("PUT", `/people/${bruno.id}/block`)).status).toBe(
      200,
    );

    expect(await seenBy(ana)).toEqual([hers]);
    expect(await seenBy(bruno)).toEqual([his]);
    expect(await seenBy(clara)).toEqual([hers, his]);
    expect((await ana.call("GET", "/people/blocked")).body).toEqual({
      people: [
        {
          id: bruno.id,
          first_name: "Bruno",
          full_name: "Bruno Costa",
          picture: null,
          hidden: false,
        },
      ],
    });
    expect((await bruno.call("GET", "/people/blocked")).body).toEqual({
      people: [],
    });
  });

  it("is undone by the one who blocked, even after they stopped reading together", async () => {
    const { ana, bruno, leave } = await three();
    const his = await published(bruno);
    await ana.call("PUT", `/people/${bruno.id}/block`);
    leave(ana);

    await bruno.call("DELETE", `/people/${ana.id}/block`);
    expect(await seenBy(ana)).toEqual([]);
    expect((await ana.call("DELETE", `/people/${bruno.id}/block`)).status).toBe(
      200,
    );

    expect(await seenBy(ana)).toEqual([his]);
    expect((await ana.call("GET", "/people/blocked")).body).toEqual({
      people: [],
    });
  });

  it("does not give back the name or picture staff hid, until staff show them again", async () => {
    const { ana, bruno } = await three();
    const grace = await signedIn({ is_admin: true });
    const picture = "https://example.test/new.png";
    const seen = async () =>
      (await ana.call("GET", "/people/blocked")).body.people;
    const hidden = {
      id: bruno.id,
      first_name: null,
      full_name: null,
      picture: null,
      hidden: true,
    };
    const shown = {
      id: bruno.id,
      first_name: "Bruno",
      full_name: "Bruno Costa",
      picture,
      hidden: false,
    };
    await ana.call("POST", `/people/${bruno.id}/reports`, { reason: "name" });
    await ana.call("PUT", `/people/${bruno.id}/block`);

    await decided(bruno, "hide");
    await conn()
      .updateTable("user")
      .set({ imageSrc: picture })
      .where("id", "=", bruno.id)
      .execute();
    expect(await seen()).toEqual([hidden]);

    await decided(bruno, "no_action");
    expect(await seen()).toEqual([shown]);

    await decided(bruno, "hide");
    expect(await seen()).toEqual([hidden]);
    await grace.call("POST", `/admin/moderation/people/${bruno.id}/show`);
    expect(await seen()).toEqual([shown]);
  });

  it("answers 404 for someone the caller does not read with, and for themselves", async () => {
    const { ana } = await three();
    const stranger = await signedIn();

    for (const { id } of [stranger, ana])
      expect((await ana.call("PUT", `/people/${id}/block`)).status).toBe(404);
  });
});

describe("deleting a comment", () => {
  it("takes it from everyone, and leaves the team its copy", async () => {
    const { ana, bruno, clara } = await three();
    const comment = await published(bruno, "You idiot");
    await report(ana, comment);

    expect((await bruno.call("DELETE", `/comments/${comment}`)).status).toBe(
      200,
    );

    expect(await seenBy(clara)).toEqual([]);
    expect(await seenBy(bruno)).toEqual([]);
    expect(await itemsAbout(bruno.id)).toMatchObject([
      {
        body: "You idiot",
        comment_id: null,
        comment_gone_at: expect.any(Date),
        decided_at: null,
      },
    ]);
    expect((await reportsOn(bruno)).length).toBe(1);
  });

  it("is only for its writer", async () => {
    const { ana, bruno } = await three();
    const comment = await published(bruno);

    expect((await ana.call("DELETE", `/comments/${comment}`)).status).toBe(404);
    expect(await seenBy(ana)).toEqual([comment]);
  });
});

describe("the terms and the offer of help", () => {
  it("records an agreement to the current terms only", async () => {
    const ana = await signedIn();

    expect(
      await ana.call("POST", "/comments/terms", { version: 0 }),
    ).toMatchObject({
      status: 403,
      body: { error: "TERMS_REQUIRED", details: { version: 1 } },
    });
    for (let i = 0; i < 2; i++)
      expect(
        (await ana.call("POST", "/comments/terms", { version: 1 })).status,
      ).toBe(200);

    expect(
      await conn()
        .selectFrom("terms_agreements")
        .select("version")
        .where("user_id", "=", ana.id)
        .execute(),
    ).toEqual([{ version: 1 }]);
  });

  it("gives a late offer of help until the app says it was shown", async () => {
    const [ana, bruno] = [await signedIn(), await signedIn()];
    const { id } = await conn()
      .insertInto("comments")
      .values({
        ...(await somewhere()),
        author_id: ana.id,
        body: "words",
        state: "help",
        answered_late: true,
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    expect((await ana.call("GET", "/comments/late-help")).body).toEqual({
      comments: [id],
    });
    await bruno.call("POST", `/comments/late-help/${id}/shown`);
    await ana.call("POST", `/comments/late-help/${id}/shown`);
    expect((await ana.call("GET", "/comments/late-help")).body).toEqual({
      comments: [],
    });
  });
});

describe("while no place for comments exists", () => {
  it("nobody reaches a comment or a person", async () => {
    const { ana, bruno } = await three();
    const comment = await published(bruno);
    setCommentAudience();

    expect((await report(ana, comment)).status).toBe(404);
    expect((await ana.call("PUT", `/people/${bruno.id}/block`)).status).toBe(
      404,
    );
  });
});

it("asks for an account on every route", async () => {
  const id = crypto.randomUUID();
  const answers = await Promise.all([
    signedOut("POST", "/comments/terms", { version: 1 }),
    signedOut("GET", "/comments/late-help"),
    signedOut("POST", `/comments/late-help/${id}/shown`),
    signedOut("DELETE", `/comments/${id}`),
    signedOut("POST", `/comments/${id}/reports`, { reason: "insult" }),
    signedOut("POST", `/people/${id}/reports`, { reason: "name" }),
    signedOut("GET", "/people/blocked"),
    signedOut("PUT", `/people/${id}/block`),
    signedOut("DELETE", `/people/${id}/block`),
  ]);
  expect(answers.map(({ status }) => status)).toEqual(Array(9).fill(401));
});
