import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import shared from "../shared/shared.plugin";
import { setCommentAudience } from "./comments/comment-audience";
import { DecisionsService } from "./items/decisions.service";
import {
  commentRow,
  conn,
  conversationOf,
  forgetPeople,
  itemsAbout,
  person,
  published,
  recordedJobs,
  seenBy,
  somewhere,
  writer,
} from "./moderation.test-helpers";
import { runModerationJob } from "./moderation.worker";
import { TeamNotices } from "./notices/team-notices";
import { Upkeep } from "./upkeep/upkeep";

const { db } = shared.store;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let posts: { channel: string; text: string }[] = [];
let slackIsUp = true;
let whilePosting = async () => {};

const slack = Bun.serve({
  port: 0,
  async fetch(request) {
    if (!slackIsUp) return new Response("down", { status: 503 });
    await whilePosting();
    const sent = new URLSearchParams(await request.text());
    posts.push({
      channel: sent.get("channel") ?? "",
      text: sent.get("text") ?? "",
    });
    return Response.json({ ok: true, ts: "1.1" });
  },
});

const notices = () =>
  new TeamNotices(db, {
    token: "test",
    apiUrl: `http://127.0.0.1:${slack.port}/api/`,
    channel: "C-MODERATION",
    adminUrl: "https://admin.example.test",
  });

const since = new Date(0);

beforeEach(async () => {
  posts = [];
  slackIsUp = true;
  whilePosting = async () => {};
  await conn()
    .updateTable("moderation_items")
    .set({ reminded_at: since })
    .where("reminded_at", "is", null)
    .execute();
});

afterEach(async () => {
  setCommentAudience();
  await forgetPeople();
});

afterAll(() => slack.stop(true));

const ago = (ms: number) => new Date(Date.now() - ms);

async function item(
  fields: {
    kind?: string;
    urgent?: boolean;
    urgentFor?: number;
    opened?: number;
    decided?: number;
    rule?: string;
    comment_id?: string;
    context_ids?: string[];
    subject?: { id: string; email: string };
  } = {},
) {
  const { opened = 0, urgentFor = opened, decided, subject, ...rest } = fields;
  const about =
    subject ?? (await person({ firstName: "Marcus", lastName: "Bell" }));
  const { id } = await conn()
    .insertInto("moderation_items")
    .values({
      kind: "refused",
      rule: "insult",
      body: "You idiot",
      language: "en",
      subject_id: about.id,
      opened_at: ago(opened),
      urgent_at: rest.urgent ? ago(urgentFor) : null,
      decided_at: decided === undefined ? null : ago(decided),
      ...rest,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { id, about };
}

describe("the notice to the team", () => {
  it.each([
    ["refused", false, "A refused comment is waiting"],
    ["help", true, "Urgent: a comment where help was offered is waiting"],
    ["reported_comment", false, "A reported comment is waiting"],
    ["reported_person", false, "A report about a person is waiting"],
  ])("for %s says the kind, the urgency and the link", async (...given) => {
    const [kind, urgent, words] = given;
    const { id, about } = await item({ kind, urgent });

    await notices().tell(id);

    expect(posts.length).toBe(1);
    expect(posts[0].channel).toBe("C-MODERATION");
    expect(posts[0].text).toContain(words);
    expect(posts[0].text).toContain(
      "https://admin.example.test/admin/moderation",
    );
    for (const secret of ["idiot", "Marcus", "Bell", about.email, "insult"])
      expect(posts[0].text).not.toContain(secret);
  });

  it("links to the queue whatever the address of the admin ends with", async () => {
    const { id } = await item();

    await new TeamNotices(db, {
      token: "test",
      apiUrl: `http://127.0.0.1:${slack.port}/api/`,
      channel: "C-MODERATION",
      adminUrl: "https://admin.example.test/",
    }).tell(id);

    expect(posts[0].text).toContain(
      "<https://admin.example.test/admin/moderation|",
    );
  });

  it("is tried again while Slack is down, and arrives once it is back", async () => {
    const { id } = await item();
    const job = {
      name: "notice" as const,
      data: { id },
      timestamp: Date.now(),
      moveToDelayed: async () => {},
      updateData: async () => {},
    };
    slackIsUp = false;

    await expect(
      runModerationJob(job, "token", { notices: notices() }),
    ).rejects.toThrow();
    slackIsUp = true;
    await runModerationJob(job, "token", { notices: notices() });

    expect(posts.length).toBe(1);
  });

  it("is not sent for an item decided meanwhile, nor without a channel", async () => {
    const { id } = await item({ decided: 0 });
    await notices().tell(id);

    const waiting = await item();
    await new TeamNotices(db, {
      token: "test",
      apiUrl: `http://127.0.0.1:${slack.port}/api/`,
      channel: "",
      adminUrl: "",
    }).tell(waiting.id);

    expect(posts).toEqual([]);
  });

  it("is repeated once, after 20 hours or 2 when urgent", async () => {
    await item({ opened: 19 * HOUR });
    await item({ opened: 1.5 * HOUR, urgent: true });
    await notices().remind();
    expect(posts).toEqual([]);

    await item({ opened: 21 * HOUR });
    await item({ opened: 2.5 * HOUR, urgent: true, kind: "help" });
    await item({ opened: 30 * HOUR, decided: HOUR });
    await notices().remind();
    await notices().remind();

    const link = "<https://admin.example.test/admin/moderation|Open the queue>";
    expect(posts.map(({ text }) => text)).toEqual([
      `Urgent, waiting for more than 2 hours: a comment where help was offered. ${link}`,
      `Waiting for more than 20 hours: a refused comment. ${link}`,
    ]);
  });

  it("counts the two hours from when an older item became urgent", async () => {
    await item({ opened: 30 * HOUR, urgent: true, urgentFor: HOUR / 4 });
    await notices().remind();
    expect(posts).toEqual([]);

    await notices().remind(new Date(Date.now() + 2 * HOUR));
    expect(posts.map(({ text }) => text)).toEqual([
      expect.stringContaining("Urgent, waiting for more than 2 hours"),
    ]);
  });

  it("still comes after two hours when the item becomes urgent during a reminder", async () => {
    const waiting = await item({ opened: 21 * HOUR });
    whilePosting = async () => {
      await conn()
        .updateTable("moderation_items")
        .set({ urgent: true, urgent_at: new Date(), reminded_at: null })
        .where("id", "=", waiting.id)
        .execute();
    };
    await notices().remind();
    whilePosting = async () => {};

    await notices().remind(new Date(Date.now() + 2 * HOUR));

    expect(posts.map(({ text }) => text)).toEqual([
      expect.stringContaining("Waiting for more than 20 hours"),
      expect.stringContaining("Urgent, waiting for more than 2 hours"),
    ]);
  });

  it("is repeated later when Slack was down", async () => {
    await item({ opened: 21 * HOUR });
    slackIsUp = false;
    await expect(notices().remind()).rejects.toThrow();
    slackIsUp = true;

    await notices().remind();

    expect(posts.length).toBe(1);
  });
});

const upkeep = () => {
  const { jobs, queued } = recordedJobs();
  return { queued, keeping: new Upkeep(db, { jobs, notices: notices() }) };
};

describe("the regular upkeep", () => {
  const waitingFor = async (ms: number) => {
    const ana = await writer();
    return conn()
      .insertInto("comments")
      .values({
        ...(await somewhere()),
        author_id: ana.id,
        body: "words",
        state: "waiting",
        created_at: ago(ms),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  };

  it("ends a comment waiting for a day as not sent, and queues the others again", async () => {
    const [old, recent] = [await waitingFor(DAY), await waitingFor(HOUR)];
    const { keeping, queued } = upkeep();

    await keeping.run();

    expect((await commentRow(old.id))?.state).toBe("unsent");
    expect((await commentRow(recent.id))?.state).toBe("waiting");
    expect(queued.filter(([, id]) => id === old.id)).toEqual([]);
    expect(queued).toContainEqual(["checkAgain", recent.id]);
  });

  it("ends the others when someone else holds a comment that waited a day, and comes back to it", async () => {
    const [held, free] = [await waitingFor(DAY), await waitingFor(DAY)];
    const stateOf = async ({ id }: typeof held) =>
      (await commentRow(id))?.state;

    await conn()
      .transaction()
      .execute(async (trx) => {
        await trx
          .selectFrom("comments")
          .select("id")
          .where("id", "=", held.id)
          .forUpdate()
          .execute();
        await upkeep().keeping.run();
        expect([await stateOf(held), await stateOf(free)]).toEqual([
          "waiting",
          "unsent",
        ]);
      });

    await upkeep().keeping.run();
    expect(await stateOf(held)).toBe("unsent");
  });

  it("erases the copies 90 days after the last decision, and keeps what was decided", async () => {
    const [grace, ana, bruno, clara] = [
      await person({ firstName: "Grace", lastName: "Lee", is_admin: true }),
      await writer(),
      await writer(),
      await writer(),
    ];
    conversationOf(ana, bruno, clara);
    const comment = await published(bruno, "You idiot");
    const { id } = await item({
      kind: "reported_comment",
      subject: bruno,
      comment_id: comment,
      context_ids: [comment],
      decided: 90 * DAY,
      urgent: true,
    });
    const pictured = await item({
      kind: "reported_person",
      subject: bruno,
      decided: 91 * DAY,
    });
    for (const [item_id, comment_id, reason] of [
      [id, comment, "insult"],
      [pictured.id, null, "picture"],
    ] as const)
      await conn()
        .insertInto("moderation_reports")
        .values({
          item_id,
          comment_id,
          subject_id: bruno.id,
          reporter_id: ana.id,
          reason,
          note: "unkind",
        })
        .execute();
    for (const [item_id, decision, wrote] of [
      [id, "keep", true],
      [pictured.id, "hide", null],
    ] as const)
      await conn()
        .insertInto("moderation_decisions")
        .values({ item_id, decision, wrote, decided_by: grace.id })
        .execute();
    await conn()
      .insertInto("hidden_profiles")
      .values({ user_id: bruno.id, item_id: pictured.id })
      .execute();
    const recent = await item({ subject: bruno, decided: 89 * DAY });
    const open = await item({ subject: bruno, opened: 200 * DAY });

    await upkeep().keeping.run();

    const service = new DecisionsService(db);
    const erased = await service.show(id, grace.id);
    expect(erased).toMatchObject({
      kind: "reported_comment",
      body: null,
      person: null,
      language: null,
      before: [],
      reports: [],
      earlier: [],
      choices: [],
      can_stop: false,
      erased_at: expect.any(String),
      decisions: [{ decision: "keep", wrote: true, by: "Grace Lee" }],
    });
    const { items } = await service.decided({ search: bruno.email });
    expect(items.map((row) => row.id)).toEqual([recent.id]);
    const later = await service.show(open.id, grace.id);
    expect(later.body).toBe("You idiot");
    expect(later.earlier).toEqual([]);
    expect(later.person?.hidden).not.toBeNull();

    expect(await seenBy(clara)).toEqual([comment]);
    expect(await seenBy(ana)).toEqual([]);
    expect(
      await conn()
        .selectFrom("moderation_reports")
        .select(["item_id", "comment_id", "note"])
        .where("reporter_id", "=", ana.id)
        .execute(),
    ).toEqual([{ item_id: null, comment_id: comment, note: null }]);
    expect(
      await conn()
        .selectFrom("hidden_profiles")
        .select("item_id")
        .where("user_id", "=", bruno.id)
        .executeTakeFirst(),
    ).toEqual({ item_id: null });
  });

  it.each([
    ["help was offered", { state: "help" }, "gone"],
    ["was refused at once", { state: "refused" }, "gone"],
    ["was refused late", { state: "refused", answered_late: true }, "kept"],
  ])(
    "takes the words of a comment %s with the copy, or leaves them",
    async (_name, fields, left) => {
      const ana = await writer();
      const { id: comment } = await conn()
        .insertInto("comments")
        .values({
          ...(await somewhere()),
          author_id: ana.id,
          body: "words",
          ...fields,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const kind = fields.state;
      await item({
        subject: ana,
        comment_id: comment,
        kind,
        decided: 91 * DAY,
      });
      const recent = await conn()
        .insertInto("comments")
        .values({
          ...(await somewhere()),
          author_id: ana.id,
          body: "words",
          ...fields,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await item({ subject: ana, comment_id: recent.id, kind, decided: DAY });

      await upkeep().keeping.run();

      expect((await commentRow(comment)) ? "kept" : "gone").toBe(left);
      expect(await commentRow(recent.id)).toBeDefined();
    },
  );

  it("starts the 90 days again when an item is decided again", async () => {
    const grace = await person({ is_admin: true });
    const { id, about } = await item({ decided: 89.9 * DAY });
    const service = new DecisionsService(db);
    const { state } = await service.show(id, grace.id);
    await service.decide(id, grace.id, { state, decision: "keep_refused" });

    await upkeep().keeping.run(new Date(Date.now() + DAY));

    expect(await itemsAbout(about.id)).toMatchObject([
      { body: "You idiot", erased_at: null },
    ]);
  });

  it("never erases an item about a minor", async () => {
    const { about } = await item({ rule: "minors", decided: 400 * DAY });

    await upkeep().keeping.run();

    expect(await itemsAbout(about.id)).toMatchObject([
      { body: "You idiot", erased_at: null },
    ]);
  });

  it("does not wait for a person someone else is working on, and comes back", async () => {
    const [busy, free] = [
      await item({ decided: 91 * DAY }),
      await item({ decided: 91 * DAY }),
    ];
    const erased = async ({ id }: typeof busy) => {
      const { erased_at } = await conn()
        .selectFrom("moderation_items")
        .select("erased_at")
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
      return erased_at !== null;
    };

    await conn()
      .transaction()
      .execute(async (trx) => {
        await trx
          .selectFrom("user")
          .select("id")
          .where("id", "=", busy.about.id)
          .forUpdate()
          .execute();
        await upkeep().keeping.run();
        expect([await erased(busy), await erased(free)]).toEqual([false, true]);
      });

    await upkeep().keeping.run();
    expect(await erased(busy)).toBe(true);
  });

  it("goes on with the rest when Slack is down, and says so", async () => {
    const { about } = await item({ decided: 91 * DAY });
    await item({ opened: 21 * HOUR });
    slackIsUp = false;

    await expect(upkeep().keeping.run()).rejects.toThrow();

    expect(await itemsAbout(about.id)).toEqual([]);
  });
});
