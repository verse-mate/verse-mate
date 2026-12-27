import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import shared from "../shared/shared.plugin";
import type { CheckResult } from "./check/comment-check";
import { setCommentAudience } from "./comments/comment-audience";
import { CommentsService } from "./comments/comments.service";
import { moderationJobs } from "./moderation.jobs";
import {
  agree,
  answering,
  commentRow,
  commentsBy,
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
const HOUR = 60 * 60 * 1000;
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

type Someone = { id: string };

async function group() {
  const [grace, sam, ana, bruno, clara] = await Promise.all([
    signedIn({ firstName: "Grace", lastName: "Lee", is_admin: true }),
    signedIn({ firstName: "Sam", lastName: "Ortiz", is_admin: true }),
    person({ firstName: "Ana", lastName: "Ribeiro" }),
    person({ firstName: "Bruno", lastName: "Costa" }),
    person({ firstName: "Clara" }),
  ]);
  await Promise.all([ana, bruno, clara].map(({ id }) => agree(id)));
  return {
    grace,
    sam,
    ana,
    bruno,
    clara,
    ...conversationOf(ana, bruno, clara),
  };
}

type Staff = Awaited<ReturnType<typeof signedIn>>;

const newest = async (about: Someone) =>
  (await itemsAbout(about.id)).slice(-1)[0].id;

async function sends(
  who: Someone,
  answer: CheckResult | CheckResult["outcome"],
  words = "words",
) {
  await new CommentsService(db, cache, { check: answering(answer).check })
    .send(who.id, words, await somewhere())
    .catch(() => {});
  const [comment] = (await commentsBy(who.id)).slice(-1);
  return { comment: comment.id, item: await newest(who) };
}

async function reports(
  by: Someone,
  comment: string,
  reason: "insult" | "worried" | "spam" = "insult",
  answer: CheckResult["outcome"] = "publish",
  note?: string,
) {
  const service = new ReportsService(db, cache, {
    check: answering(answer).check,
  });
  await service.reportComment(by.id, comment, { reason, note });
  const { author_id } = (await commentRow(comment)) as { author_id: string };
  const item = await newest({ id: author_id });
  await service.checkReported(item);
  return item;
}

async function reportsPerson(
  by: Someone,
  about: Someone,
  reason: "name" | "picture" = "picture",
) {
  await new ReportsService(db, cache).reportPerson(by.id, about.id, { reason });
  return newest(about);
}

const items = "/admin/moderation/items";

const open = async (staff: Staff, id: string) =>
  (await staff.call("GET", `${items}/${id}`)).body;

type Choice = {
  decision: string;
  wrote?: boolean;
  stop_reason?: string;
};

const decideOn = (
  staff: Staff,
  id: string,
  state: string,
  choice: string | Choice,
) =>
  staff.call("POST", `${items}/${id}/decisions`, {
    state,
    ...(typeof choice === "string" ? { decision: choice } : choice),
  });

const decide = async (staff: Staff, id: string, choice: string | Choice) =>
  decideOn(staff, id, (await open(staff, id)).state, choice);

const mine = <T extends { id: string }>(rows: T[], ids: string[]) =>
  rows.filter(({ id }) => ids.includes(id)).map(({ id }) => id);

const people = "/admin/moderation/people";

describe("the queue", () => {
  it("puts safety and minors first, then the oldest, without any words", async () => {
    const { grace, ana, bruno, clara } = await group();
    const old = await sends(ana, "refuse", "You idiot");
    await conn()
      .updateTable("moderation_items")
      .set({ opened_at: new Date(Date.now() - 24 * HOUR) })
      .where("id", "=", old.item)
      .execute();
    const later = await sends(clara, "refuse", "rude");
    const help = await sends(bruno, "help", "I want to die");
    const minor = await sends(clara, {
      outcome: "refuse",
      rule: "minors",
      language: "en",
    });
    const picture = await reportsPerson(ana, bruno);
    const ids = [old.item, later.item, help.item, minor.item, picture];

    const { body } = await grace.call("GET", items);

    expect(mine(body.items, ids)).toEqual([
      help.item,
      minor.item,
      old.item,
      later.item,
      picture,
    ]);
    const row = (id: string) =>
      body.items.find((item: { id: string }) => item.id === id);
    expect(row(help.item)).toEqual({
      id: help.item,
      kind: "help",
      urgent: true,
      covered: false,
      name: "Bruno Costa",
      rule: null,
      reasons: [],
      opened_at: expect.any(String),
      decided_at: null,
      erased_at: null,
      last: null,
    });
    expect(row(minor.item)).toMatchObject({ urgent: true, covered: true });
    expect(row(picture)).toMatchObject({
      kind: "reported_person",
      covered: true,
      reasons: ["picture"],
    });
    expect(JSON.stringify(body)).not.toMatch(/idiot|want to die|rude/);
  });

  it("gives the number waiting and whether one is urgent", async () => {
    const { grace, ana, bruno } = await group();
    const count = async () =>
      (await grace.call("GET", "/admin/moderation/count")).body;
    const before = await count();

    const { item } = await sends(ana, "refuse");
    expect(await count()).toEqual({ ...before, waiting: before.waiting + 1 });
    await sends(bruno, "help");
    expect(await count()).toEqual({
      waiting: before.waiting + 2,
      urgent: before.urgent + 1,
    });

    await decide(grace, item, "keep_refused");
    expect((await count()).waiting).toBe(before.waiting + 1);
  });
});

describe("an item", () => {
  it("shows a refused comment with who wrote it, and never the conversation", async () => {
    const { grace, ana, bruno } = await group();
    await published(bruno, "Good morning", { agoMs: 1000 });
    const { item } = await sends(ana, "refuse", "You idiot");

    expect(await open(grace, item)).toMatchObject({
      kind: "refused",
      body: "You idiot",
      rule: "insult",
      language: "en",
      person: {
        id: ana.id,
        name: "Ana Ribeiro",
        email: ana.email,
        stopped: null,
        hidden: null,
      },
      before: [],
      reports: [],
      earlier: [],
      decisions: [],
      comment_gone_at: null,
      published_since: null,
      choices: ["keep_refused", "publish"],
      asks_wrote: false,
      can_stop: true,
    });
  });

  it("shows a reported comment with its conversation and its reports, and never who made them", async () => {
    const { grace, ana, bruno, clara } = await group();
    const gone = await published(clara, "Deleted later", { agoMs: 3000 });
    await published(clara, "How was your week?", { agoMs: 2000 });
    const comment = await published(bruno, "You idiot");
    const item = await reports(ana, comment, "insult", "publish", "unkind");
    await reports(clara, comment, "spam");
    await new CommentsService(db, cache).remove(clara.id, gone);

    const shown = await open(grace, item);

    expect(shown).toMatchObject({
      kind: "reported_comment",
      body: "You idiot",
      seen_by_others: true,
      before: [{ name: "Clara Test", body: "How was your week?" }],
      reports: [
        { reason: "insult", note: "unkind", at: expect.any(String) },
        { reason: "spam", note: null, at: expect.any(String) },
      ],
      choices: ["remove", "keep"],
    });
    const sent = JSON.stringify(shown);
    for (const secret of [ana.id, ana.email, "Ana Ribeiro", clara.email])
      expect(sent).not.toContain(secret);
  });

  it("says the writer has published another comment since", async () => {
    const { grace, ana } = await group();
    const { item } = await sends(ana, "refuse", "You idiot");
    await published(ana, "I disagree", { agoMs: -1000 });

    expect((await open(grace, item)).published_since).toEqual(
      expect.any(String),
    );
  });

  it("counts the people who reported, not their reports", async () => {
    const { grace, ana, bruno, clara } = await group();
    await reportsPerson(ana, bruno, "name");
    const item = await reportsPerson(ana, bruno, "picture");
    expect(await open(grace, item)).toMatchObject({
      reporters: 1,
      reports: [{ reason: "name" }, { reason: "picture" }],
    });

    await reportsPerson(clara, bruno, "name");

    expect((await open(grace, item)).reporters).toBe(2);
  });

  it("offers no Publish once the comment was deleted or its writer left", async () => {
    const { grace, ana, bruno, leave } = await group();
    const deleted = await sends(ana, "refuse", "You idiot");
    const left = await sends(bruno, "refuse", "You fool");
    await new CommentsService(db, cache).remove(ana.id, deleted.comment);
    leave(bruno);

    expect(await open(grace, deleted.item)).toMatchObject({
      body: "You idiot",
      comment_gone_at: expect.any(String),
      choices: ["keep_refused"],
    });
    expect(await open(grace, left.item)).toMatchObject({
      body: "You fool",
      writer_left: true,
      choices: ["keep_refused"],
    });
    for (const { item } of [deleted, left])
      expect((await decide(grace, item, "publish")).status).toBe(400);
  });

  it("lists the earlier decisions about the person", async () => {
    const { grace, ana, bruno } = await group();
    const first = await reports(ana, await published(bruno));
    await decide(grace, first, { decision: "remove", stop_reason: "insults" });
    await grace.call("POST", `/admin/moderation/people/${bruno.id}/allow`);
    const { item } = await sends(bruno, "refuse");

    expect((await open(grace, item)).earlier).toEqual([
      { what: "allowed", by: "Grace Lee", at: expect.any(String) },
      {
        what: "remove",
        by: "Grace Lee",
        at: expect.any(String),
        wrote: null,
        stopped: true,
        item_id: first,
        this_comment: false,
      },
    ]);
  });

  it("tells a decision on this same comment from the others", async () => {
    const { grace, ana, clara, bruno } = await group();
    const other = await reports(ana, await published(bruno));
    await decide(grace, other, "remove");
    const comment = await published(bruno);
    const before = await reports(ana, comment);
    await decide(grace, before, "keep");

    const { earlier } = await open(grace, await reports(clara, comment));

    expect(earlier).toMatchObject([
      { what: "keep", item_id: before, this_comment: true },
      { what: "remove", item_id: other, this_comment: false },
    ]);
  });

  it("answers 404 once its person deleted the account", async () => {
    const { grace, ana } = await group();
    const { item } = await sends(ana, "refuse");
    const { state } = await open(grace, item);
    await conn().deleteFrom("user").where("id", "=", ana.id).execute();

    expect((await grace.call("GET", `${items}/${item}`)).status).toBe(404);
    expect((await decideOn(grace, item, state, "publish")).status).toBe(404);
  });
});

describe("deciding", () => {
  it("publishes a refused comment, dated now, and records who did it", async () => {
    const { announced, grace, ana, bruno } = await group();
    const { comment, item } = await sends(ana, "refuse");
    await conn()
      .updateTable("comments")
      .set({ created_at: new Date(Date.now() - HOUR) })
      .where("id", "=", comment)
      .execute();
    const before = Date.now();

    const { status, body } = await decide(grace, item, "publish");

    expect(status).toBe(200);
    expect(body).toMatchObject({
      applied: true,
      item: {
        decisions: [
          {
            decision: "publish",
            by: "Grace Lee",
            wrote: null,
            stopped: false,
            at: expect.any(String),
          },
        ],
      },
    });
    expect(await seenBy(bruno)).toEqual([comment]);
    expect(await seenBy(ana)).toEqual([comment]);
    expect(announced).toEqual([comment]);
    const row = await commentRow(comment);
    expect(row?.published_at?.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("keeps a refused comment refused", async () => {
    const { grace, ana, bruno } = await group();
    const { comment, item } = await sends(ana, "refuse");

    await decide(grace, item, "keep_refused");

    expect(await seenBy(bruno)).toEqual([]);
    expect((await commentRow(comment))?.state).toBe("refused");
  });

  it("brings back a comment the second check had hidden, except for who reported it", async () => {
    const { grace, ana, bruno, clara } = await group();
    const comment = await published(bruno, "words", { agoMs: HOUR });
    const dated = (await commentRow(comment))?.published_at;
    const item = await reports(ana, comment, "insult", "refuse");
    expect(await open(grace, item)).toMatchObject({
      hidden_by_check: true,
      seen_by_others: false,
    });

    await decide(grace, item, "keep");

    expect(await seenBy(clara)).toEqual([comment]);
    expect(await seenBy(ana)).toEqual([]);
    expect((await commentRow(comment))?.published_at).toEqual(dated as Date);
  });

  it("removes a comment for everyone but its writer", async () => {
    const { grace, ana, bruno, clara } = await group();
    const comment = await published(bruno);
    const item = await reports(ana, comment);

    await decide(grace, item, "remove");

    expect(await seenBy(clara)).toEqual([]);
    expect(await seenBy(bruno)).toEqual([comment]);
    expect((await commentRow(comment))?.state).toBe("removed");
  });

  it("never publishes a comment where help was offered, and asks whether someone wrote", async () => {
    const { grace, ana } = await group();
    const { comment, item } = await sends(ana, "help");

    expect((await decide(grace, item, "publish")).status).toBe(400);
    expect((await decide(grace, item, "answered")).status).toBe(400);
    expect(
      (await decide(grace, item, { decision: "answered", wrote: true })).body,
    ).toMatchObject({
      applied: true,
      item: { decisions: [{ decision: "answered", wrote: true }] },
    });
    expect((await commentRow(comment))?.state).toBe("help");

    const again = await decide(grace, item, {
      decision: "answered",
      wrote: false,
    });
    expect(
      again.body.item.decisions.map(({ wrote }: { wrote: boolean }) => wrote),
    ).toEqual([false, true]);
  });

  it("asks whether someone wrote when a reader is worried", async () => {
    const { grace, ana, bruno, clara } = await group();
    const comment = await published(bruno);
    const item = await reports(ana, comment, "worried");
    expect(await open(grace, item)).toMatchObject({
      asks_wrote: true,
      can_stop: false,
    });

    expect((await decide(grace, item, "keep")).status).toBe(400);
    const { body } = await decide(grace, item, {
      decision: "keep",
      wrote: true,
    });

    expect(body.item.decisions).toMatchObject([
      { decision: "keep", wrote: true },
    ]);
    expect(await seenBy(ana)).toEqual([comment]);
    expect(await seenBy(clara)).toEqual([comment]);
  });

  it("hides a name and picture, and shows them again with no action", async () => {
    const { grace, ana, bruno } = await group();
    const item = await reportsPerson(ana, bruno);
    expect(await open(grace, item)).toMatchObject({
      choices: ["hide", "no_action"],
      body: null,
      covered: true,
    });

    await decide(grace, item, "hide");
    expect((await open(grace, item)).person.hidden).toEqual({
      by: "Grace Lee",
      at: expect.any(String),
      from_this_item: true,
    });

    await decide(grace, item, "no_action");
    expect((await open(grace, item)).person.hidden).toBeNull();
  });

  it("does not show again a name another item hid", async () => {
    const { grace, ana, bruno } = await group();
    const first = await reportsPerson(ana, bruno);
    await decide(grace, first, "hide");
    const second = await reportsPerson(ana, bruno, "name");

    await decide(grace, second, "no_action");

    expect((await open(grace, first)).person.hidden.from_this_item).toBe(true);
    expect((await open(grace, second)).person.hidden.from_this_item).toBe(
      false,
    );
  });

  it("leaves an item about a member of the team to someone else", async () => {
    const { grace, sam, ana, bruno, clara } = await group();
    conversationOf(ana, bruno, clara, sam);
    const item = await reportsPerson(ana, sam);
    const { state } = await open(sam, item);

    expect(await open(sam, item)).toMatchObject({
      about_you: true,
      choices: [],
      can_stop: false,
    });
    expect((await decideOn(sam, item, state, "no_action")).status).toBe(400);

    expect(await open(grace, item)).toMatchObject({ about_you: false });
    await decide(grace, item, { decision: "hide", stop_reason: "insults" });
    for (const what of ["allow", "show"])
      expect(
        (await sam.call("POST", `/admin/moderation/people/${sam.id}/${what}`))
          .status,
      ).toBe(403);
    expect((await open(grace, item)).person).toMatchObject({
      stopped: { by: "Grace Lee" },
      hidden: { by: "Grace Lee" },
    });
    const { stopped, hidden } = (await sam.call("GET", people)).body;
    for (const list of [stopped, hidden])
      expect(
        list.find(({ person }: { person: Someone }) => person.id === sam.id),
      ).toMatchObject({ about_you: true });
  });

  it("takes only the decisions of its kind", async () => {
    const { grace, ana, bruno } = await group();
    const refused = await sends(ana, "refuse");
    const reported = await reportsPerson(ana, bruno);

    for (const decision of ["remove", "keep", "answered", "hide", "no_action"])
      expect((await decide(grace, refused.item, decision)).status).toBe(400);
    for (const decision of ["remove", "keep", "publish", "keep_refused"])
      expect((await decide(grace, reported, decision)).status).toBe(400);
    expect((await open(grace, refused.item)).decisions).toEqual([]);
  });
});

describe("deciding again", () => {
  it("replaces the effect of the decision before, and keeps both", async () => {
    const { grace, sam, ana, bruno, clara } = await group();
    const { comment, item } = await sends(ana, "refuse");

    await decide(grace, item, "publish");
    await decide(sam, item, "keep_refused");
    expect(await seenBy(bruno)).toEqual([]);
    expect(await seenBy(ana)).toEqual([comment]);
    expect((await commentRow(comment))?.state).toBe("removed");

    const { body } = await decide(grace, item, "publish");
    expect(await seenBy(bruno)).toEqual([comment]);
    expect(
      body.item.decisions.map(
        ({ decision, by }: { decision: string; by: string }) => [decision, by],
      ),
    ).toEqual([
      ["publish", "Grace Lee"],
      ["keep_refused", "Sam Ortiz"],
      ["publish", "Grace Lee"],
    ]);

    const other = await published(bruno);
    const reported = await reports(ana, other);
    await decide(grace, reported, "remove");
    await decide(grace, reported, "keep");
    expect(await seenBy(clara)).toEqual([comment, other]);
    expect(await seenBy(ana)).toEqual([comment]);
  });

  it("does not lift a stop", async () => {
    const { grace, ana, bruno, clara } = await group();
    const comment = await published(bruno);
    const item = await reports(ana, comment);
    await decide(grace, item, { decision: "remove", stop_reason: "insults" });

    const { body } = await decide(grace, item, "keep");

    expect(await seenBy(clara)).toEqual([comment]);
    expect(body.item.person.stopped).toEqual({
      by: "Grace Lee",
      at: expect.any(String),
    });
  });
});

describe("a decision made on an item that has changed", () => {
  it("applies one of two made at the same moment", async () => {
    const { grace, sam, ana, bruno } = await group();
    const comment = await published(bruno);
    const item = await reports(ana, comment);
    const { state } = await open(sam, item);

    const answers = await Promise.all([
      decideOn(grace, item, state, "remove"),
      decideOn(sam, item, state, "keep"),
    ]);

    expect(answers.map(({ body }) => body.applied).sort()).toEqual([
      false,
      true,
    ]);
    const { decisions } = await open(sam, item);
    expect(decisions.length).toBe(1);
    expect(answers[0].body.item.decisions).toEqual(decisions);
    expect(answers[1].body.item.decisions).toEqual(decisions);
    expect((await commentRow(comment))?.state).toBe(
      decisions[0].decision === "keep" ? "published" : "removed",
    );
  });

  it.each([
    ["a worry", { decision: "keep" }],
    ["another report", { decision: "keep" }],
    ["the comment deleted", { decision: "remove" }],
  ])("applies nothing after %s", async (what, choice) => {
    const { grace, ana, bruno, clara } = await group();
    const comment = await published(bruno);
    const item = await reports(ana, comment);
    const { state } = await open(grace, item);
    if (what === "a worry") await reports(clara, comment, "worried");
    if (what === "another report") await reports(clara, comment, "spam");
    if (what === "the comment deleted")
      await new CommentsService(db, cache).remove(bruno.id, comment);

    const { status, body } = await decideOn(grace, item, state, choice);

    expect(status).toBe(200);
    expect(body).toMatchObject({ applied: false, item: { decisions: [] } });
    expect(body.item).toEqual(await open(grace, item));
  });

  it("does not undo what was decided on another item of the same comment", async () => {
    const { grace, sam, ana, bruno, clara } = await group();
    const comment = await published(bruno);
    const first = await reports(ana, comment);
    await decide(grace, first, "keep");
    const { state } = await open(sam, first);
    await decide(grace, await reports(clara, comment), "remove");

    const { body } = await decideOn(sam, first, state, "keep");

    expect(body).toMatchObject({
      applied: false,
      item: { seen_by_others: false },
    });
    expect((await commentRow(comment))?.state).toBe("removed");
  });

  it("publishes nothing after the writer left", async () => {
    const { grace, ana, leave } = await group();
    const { comment, item } = await sends(ana, "refuse");
    const { state } = await open(grace, item);
    leave(ana);

    expect((await decideOn(grace, item, state, "publish")).body).toMatchObject({
      applied: false,
      item: { writer_left: true, choices: ["keep_refused"] },
    });
    expect((await commentRow(comment))?.state).toBe("refused");
  });

  it("stops nobody when the person turned out to be in danger", async () => {
    const { grace, ana, bruno } = await group();
    const item = await reports(ana, await published(bruno));
    const { state } = await open(grace, item);
    await sends(bruno, "help");

    const { body } = await decideOn(grace, item, state, {
      decision: "remove",
      stop_reason: "insults",
    });

    expect(body).toMatchObject({ applied: false, item: { can_stop: false } });
    expect(body.item.person.stopped).toBeNull();
  });
});

describe("stopping a person", () => {
  it("asks for a reason, holds waiting comments back, and lists who did it and why", async () => {
    const { grace, ana, bruno } = await group();
    const item = await reports(ana, await published(bruno));
    const { id: waiting } = await conn()
      .insertInto("comments")
      .values({
        ...(await somewhere()),
        author_id: bruno.id,
        body: "words",
        state: "waiting",
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    expect(
      (await decide(grace, item, { decision: "remove", stop_reason: "  " }))
        .status,
    ).toBe(400);
    expect((await open(grace, item)).decisions).toEqual([]);
    const { body } = await decide(grace, item, {
      decision: "remove",
      stop_reason: " Insults, twice ",
    });

    expect(body.item).toMatchObject({
      can_stop: false,
      decisions: [{ stopped: true }],
      person: { stopped: { by: "Grace Lee" } },
    });
    expect((await commentRow(waiting))?.state).toBe("unsent");
    expect(
      (await grace.call("GET", people)).body.stopped.filter(
        ({ person }: { person: Someone }) => person.id === bruno.id,
      ),
    ).toEqual([
      {
        person: { id: bruno.id, name: "Bruno Costa", email: bruno.email },
        by: "Grace Lee",
        at: expect.any(String),
        about_you: false,
        reason: "Insults, twice",
      },
    ]);
  });

  it("goes together with hiding the name and picture", async () => {
    const { grace, ana, bruno } = await group();
    const item = await reportsPerson(ana, bruno);

    const { body } = await decide(grace, item, {
      decision: "hide",
      stop_reason: "insults",
    });

    expect(body.item).toMatchObject({
      decisions: [{ decision: "hide", stopped: true }],
      person: { stopped: { by: "Grace Lee" }, hidden: { by: "Grace Lee" } },
    });
  });

  it.each([
    ["publish", "refused"],
    ["keep", "reported"],
    ["no_action", "person"],
  ])("is refused with %s", async (decision, kind) => {
    const { grace, ana, bruno } = await group();
    const item =
      kind === "refused"
        ? (await sends(bruno, "refuse")).item
        : kind === "reported"
          ? await reports(ana, await published(bruno))
          : await reportsPerson(ana, bruno);

    const { status } = await decide(grace, item, {
      decision,
      stop_reason: "insults",
    });

    expect(status).toBe(400);
    expect(await open(grace, item)).toMatchObject({
      decisions: [],
      person: { stopped: null },
    });
  });

  it("is refused on any item of a person who may be in danger, until that is answered", async () => {
    const { grace, ana, bruno } = await group();
    const worried = await reports(ana, await published(bruno), "worried");
    const { item } = await sends(bruno, "refuse");
    const stopping = { decision: "keep_refused", stop_reason: "insults" };

    expect((await open(grace, item)).can_stop).toBe(false);
    expect((await decide(grace, item, stopping)).status).toBe(400);
    expect(
      (
        await decide(grace, worried, {
          decision: "remove",
          wrote: true,
          stop_reason: "insults",
        })
      ).status,
    ).toBe(400);

    await decide(grace, worried, { decision: "keep", wrote: true });
    expect((await open(grace, item)).can_stop).toBe(true);
    expect((await decide(grace, item, stopping)).body.applied).toBe(true);
  });

  it("leaves the first record as it is", async () => {
    const { grace, sam, ana, bruno } = await group();
    const first = await reports(ana, await published(bruno));
    await decide(grace, first, { decision: "remove", stop_reason: "insults" });
    const { item } = await sends(bruno, "refuse");
    const second = await reportsPerson(ana, bruno);
    expect(item).toBe(first);

    expect(await open(sam, second)).toMatchObject({
      can_stop: false,
      person: { stopped: { by: "Grace Lee" } },
    });
    expect(
      (await decide(sam, second, { decision: "hide", stop_reason: "again" }))
        .status,
    ).toBe(400);
    expect((await open(sam, second)).person.stopped.by).toBe("Grace Lee");
  });

  it("is never lifted by the person it is about, however the id is written", async () => {
    const { grace, sam } = await group();
    await conn()
      .insertInto("comment_stops")
      .values({ user_id: sam.id, stopped_by: grace.id, reason: "insults" })
      .execute();

    for (const id of [sam.id, sam.id.toUpperCase()])
      expect((await sam.call("POST", `${people}/${id}/allow`)).status).toBe(
        403,
      );
    expect((await grace.call("POST", `${people}/${sam.id}/allow`)).status).toBe(
      200,
    );
  });

  it("is lifted from the list, and says who lifted it", async () => {
    const { grace, sam, ana, bruno } = await group();
    await decide(grace, await reports(ana, await published(bruno)), {
      decision: "remove",
      stop_reason: "insults",
    });
    await decide(grace, await reportsPerson(ana, bruno), "hide");

    for (const what of ["allow", "show"])
      expect(
        (await sam.call("POST", `${people}/${bruno.id}/${what}`)).status,
      ).toBe(200);

    const { body } = await grace.call("GET", people);
    for (const list of [body.stopped, body.hidden])
      expect(
        list.some(({ person }: { person: Someone }) => person.id === bruno.id),
      ).toBe(false);
    const { comment } = await sends(bruno, "publish");
    expect((await commentRow(comment))?.state).toBe("published");
    const next = await sends(bruno, "refuse");
    expect((await open(grace, next.item)).earlier.slice(0, 2)).toEqual([
      { what: "shown", by: "Sam Ortiz", at: expect.any(String) },
      { what: "allowed", by: "Sam Ortiz", at: expect.any(String) },
    ]);
  });
});

describe("the decided items", () => {
  const decidedBy = "/admin/moderation/decided";

  it("are found by part of a name or an email, and by nothing else", async () => {
    const { grace, ana, bruno } = await group();
    const { item } = await sends(ana, "refuse", "You idiot");
    await sends(bruno, "refuse");
    await decide(grace, item, "keep_refused");
    const find = async (text: string) =>
      (await grace.call("POST", decidedBy, { search: text })).body.items;

    for (const text of [ana.email.toUpperCase(), ` ${ana.email} `])
      expect(await find(text)).toMatchObject([
        {
          id: item,
          name: "Ana Ribeiro",
          last: { decision: "keep_refused", by: "Grace Lee" },
        },
      ]);
    expect(mine(await find("ana rib"), [item])).toEqual([item]);
    expect(mine(await find("bruno"), [item])).toEqual([]);
    expect(await find("%_%")).toEqual([]);
    expect(await find(`nobody-${crypto.randomUUID()}`)).toEqual([]);
  });

  it("come newest first, 50 at a time", async () => {
    const { grace, ana } = await group();
    const at = (i: number) => new Date(Date.now() - i * 1000);
    await conn()
      .insertInto("moderation_items")
      .values(
        Array.from({ length: 53 }, (_, i) => ({
          kind: "refused",
          subject_id: ana.id,
          body: "words",
          rule: "insult",
          decided_at: at(Math.floor(i / 2)),
        })),
      )
      .execute();
    const page = async (before = "") =>
      (await grace.call("POST", decidedBy, { search: ana.email, before })).body;

    const first = await page();
    const second = await page(first.next);

    expect([first.items.length, second.items.length, second.next]).toEqual([
      50,
      3,
      null,
    ]);
    const all = [...first.items, ...second.items];
    expect(new Set(all.map(({ id }) => id)).size).toBe(53);
    const dates = all.map(({ decided_at }) => decided_at);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it.each(["2026-13-45T99:99:99.999Z", "0000-01-01T00:00:00.000Z"])(
    "refuse a page that starts at %s, which is no date",
    async (at) => {
      const { grace } = await group();
      const before = `${at}_${crypto.randomUUID()}`;

      expect((await grace.call("POST", decidedBy, { before })).status).toBe(
        400,
      );
    },
  );
});

it("is closed to readers and signed-out callers, on every route", async () => {
  const { ana, grace } = await group();
  const reader = await signedIn();
  const { item } = await sends(ana, "refuse");
  const { state } = await open(grace, item);
  const routes: [string, string, unknown?][] = [
    ["GET", "/admin/moderation/count"],
    ["GET", items],
    ["GET", `${items}/${item}`],
    ["POST", `${items}/${item}/decisions`, { state, decision: "publish" }],
    ["POST", "/admin/moderation/decided", {}],
    ["GET", "/admin/moderation/people"],
    ["POST", `/admin/moderation/people/${ana.id}/allow`],
    ["POST", `/admin/moderation/people/${ana.id}/show`],
  ];

  for (const [method, path, body] of routes) {
    expect((await reader.call(method, path, body)).status).toBe(403);
    expect((await signedOut(method, path, body)).status).toBe(401);
  }
  expect((await open(grace, item)).decisions).toEqual([]);
});
