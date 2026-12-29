import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { db as Database } from "database";

import {
  reconcileClassMeetings,
  swapCopyOfRecord,
  tieWaitingCopies,
} from "./coach-class-meeting";
import { COACH_PIPELINE_LIVE } from "./coach-cutover";
import { CoachReshareService } from "./coach-reshare.service";
import { botClassKey } from "./coach-upload.service";
import { CoachService } from "./coach.service";

import type { CoachReportsWriter } from "./repository/coach-reports.repository";

const conn = Database.getOrCreateConnection();
const A = "cmr-a";
const B = "cmr-b";
const shiftDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
const DATE = shiftDays(new Date().toISOString().slice(0, 10), -3);
const KEY = "class:cmr-1";
let tick = 0;

async function clear() {
  await conn
    .deleteFrom("coach_intake_sessions")
    .where("source_session_id", "like", "%cmr-%")
    .execute();
  await conn.deleteFrom("coach_reports").where("id", "like", "cmr-%").execute();
  await conn
    .deleteFrom("coach_classes")
    .where("coach_id", "in", [A, B])
    .execute();
  await conn.deleteFrom("coach_leaders").where("slug", "in", [A, B]).execute();
}

async function leaders() {
  for (const slug of [A, B])
    await conn
      .insertInto("coach_leaders")
      .values({ slug, email: `${slug}@example.test`, name: slug })
      .execute();
}

const ff = (name: string) => `ff-cmr-${name}`;
const nt = (name: string) => `notetaker:cmr-${name}`;

async function copy(id: string, over: Record<string, unknown> = {}) {
  tick += 1;
  const notetaker = id.startsWith("notetaker:");
  await conn
    .insertInto("coach_intake_sessions")
    .values({
      source_session_id: id,
      source: notetaker ? "notetaker" : "bot",
      coach_id: A,
      matched_by: "title_match",
      title: "Harbor Study",
      session_date: DATE,
      state: "observed",
      class_key: KEY,
      observed_at: new Date(Date.parse(`${DATE}T00:00:00Z`) + tick * 60_000),
      ...over,
    })
    .execute();
}

async function reported(id: string, state = "scored") {
  const reportId = `cmr-${id.replace(/[^a-z0-9]/gi, "")}`;
  await conn
    .insertInto("coach_reports")
    .values({
      id: reportId,
      coach_id: A,
      session_date: DATE,
      source_session_id: id,
      legacy_ids: [],
      summary: {},
      metrics: {},
      body: {},
      held: true,
    })
    .execute();
  await conn
    .updateTable("coach_intake_sessions")
    .set({ report_id: reportId, state })
    .where("source_session_id", "=", id)
    .execute();
}

const row = (id: string) =>
  conn
    .selectFrom("coach_intake_sessions")
    .selectAll()
    .where("source_session_id", "=", id)
    .executeTakeFirstOrThrow();

const settle = (live = true) => reconcileClassMeetings(Database, { live });

const headOf = async (...ids: string[]) =>
  (await Promise.all(ids.map(row)))
    .filter((r) => r.fallback_of === null)
    .map((r) => r.source_session_id);

beforeEach(async () => {
  await clear();
  await leaders();
});
afterEach(clear);

describe("which copy of a class meeting goes ahead", () => {
  it("the notetaker's goes ahead and the Fireflies copy is its fallback, superseded once it has a report", async () => {
    await copy(ff("1"));
    await copy(nt("1"));
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([nt("1")]);
    expect(await row(ff("1"))).toMatchObject({
      fallback_of: nt("1"),
      state: "observed",
    });
    await reported(nt("1"));
    await settle();
    expect(await row(ff("1"))).toMatchObject({
      state: "duplicate",
      duplicate_of: nt("1"),
      superseded_from: "observed",
    });
  });

  it("a notetaker copy at exactly 90% of the Fireflies length goes ahead, under it does not", async () => {
    await copy(ff("1"), { duration_minutes: 100 });
    await copy(nt("1"), { duration_minutes: 90 });
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([nt("1")]);

    await clear();
    await leaders();
    await copy(ff("1"), { duration_minutes: 100 });
    await copy(nt("1"), { duration_minutes: 89.9 });
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([ff("1")]);
    expect((await row(nt("1"))).fallback_of).toBe(ff("1"));
  });

  it("a copy with no listed length is never judged short", async () => {
    await copy(ff("1"), { duration_minutes: 100 });
    await copy(nt("1"));
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([nt("1")]);
    await clear();
    await leaders();
    await copy(ff("1"));
    await copy(nt("1"), { duration_minutes: 10 });
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([nt("1")]);
  });

  it("a short notetaker copy that is going ahead hands over to the Fireflies copy observed later", async () => {
    await copy(nt("1"), { duration_minutes: 50 });
    await settle();
    expect(await headOf(nt("1"))).toEqual([nt("1")]);
    await copy(ff("1"), { duration_minutes: 100 });
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([ff("1")]);
  });

  it("a Fireflies copy waiting for the notetaker stops waiting when a short notetaker copy arrives", async () => {
    await copy(ff("1"), {
      duration_minutes: 100,
      waiting_until: new Date(Date.now() + 3_600_000),
    });
    await copy(nt("1"), { duration_minutes: 50 });
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([ff("1")]);
    expect((await row(ff("1"))).waiting_until).toBeNull();
  });

  it("a report already made stands, whatever the lengths", async () => {
    await copy(nt("1"), { duration_minutes: 50 });
    await reported(nt("1"));
    await copy(ff("1"), { duration_minutes: 100 });
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([nt("1")]);
    expect(await row(ff("1"))).toMatchObject({
      state: "duplicate",
      duplicate_of: nt("1"),
    });
  });

  it("a full-length notetaker copy arriving late takes over from a Fireflies copy with no report", async () => {
    await copy(ff("1"), { duration_minutes: 60, state: "retained" });
    await settle();
    await copy(nt("1"), { duration_minutes: 60 });
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([nt("1")]);
  });

  it("when the copy going ahead fails for good the fallback goes ahead at once", async () => {
    await copy(nt("1"));
    await copy(ff("1"));
    await settle();
    await conn
      .updateTable("coach_intake_sessions")
      .set({ state: "retrieval_failed" })
      .where("source_session_id", "=", nt("1"))
      .execute();
    await settle();
    expect(await headOf(ff("1"))).toEqual([ff("1")]);
    expect((await row(nt("1"))).fallback_of).toBe(ff("1"));
    expect((await row(ff("1"))).state).toBe("observed");
  });

  it("when nobody spoke in the copy going ahead, the other copy of the meeting goes ahead", async () => {
    await copy(nt("1"));
    await copy(ff("1"));
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([nt("1")]);
    await conn
      .updateTable("coach_intake_sessions")
      .set({ state: "no_transcript", no_transcript_from: "retained" })
      .where("source_session_id", "=", nt("1"))
      .execute();
    await settle();
    expect(await headOf(ff("1"))).toEqual([ff("1")]);
    expect((await row(nt("1"))).state).toBe("no_transcript");
  });

  it("when both copies have failed neither is held as the other's fallback", async () => {
    await copy(nt("1"));
    await copy(ff("1"));
    await settle();
    await conn
      .updateTable("coach_intake_sessions")
      .set({ state: "retrieval_failed" })
      .where("source_session_id", "in", [nt("1"), ff("1")])
      .execute();
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([ff("1"), nt("1")]);
  });

  it("a Fireflies copy that fails after a late short notetaker copy hands over to it", async () => {
    await copy(ff("1"), { duration_minutes: 100 });
    await copy(nt("1"), { duration_minutes: 50 });
    await settle();
    expect((await row(nt("1"))).fallback_of).toBe(ff("1"));
    await conn
      .updateTable("coach_intake_sessions")
      .set({ state: "retrieval_failed" })
      .where("source_session_id", "=", ff("1"))
      .execute();
    await settle();
    expect(await headOf(nt("1"))).toEqual([nt("1")]);
  });
});

describe("copies the reconcile must not get wrong", () => {
  it("the copy a leader was already shown stands over an earlier copy only reported", async () => {
    await copy(nt("1"));
    await copy(ff("1"));
    await reported(nt("1"));
    await reported(ff("1"), "delivered");
    await conn
      .updateTable("coach_intake_sessions")
      .set({ published: true, delivered_to: ["cmr-a@example.test"] })
      .where("source_session_id", "=", ff("1"))
      .execute();
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([ff("1")]);
  });

  it("a copy marked a duplicate of an upload is not revived when the copy of record has no report", async () => {
    await copy(nt("1"));
    await copy(ff("1"), {
      state: "duplicate",
      duplicate_of: "cmr-upload",
      fallback_of: nt("1"),
    });
    await settle();
    expect(await row(ff("1"))).toMatchObject({
      state: "duplicate",
      duplicate_of: "cmr-upload",
    });
  });

  it("a rotating class's copy the model could not attribute hands the class meeting to the other copy", async () => {
    const made = await conn
      .insertInto("coach_rotating_classes")
      .values({ name: "Harbor cmr", group_email: "cmr-group@example.test" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const rotating = {
      coach_id: null,
      rotating_class_id: made.id,
      class_key: `rotating:${made.id}`,
    };
    await copy(nt("1"), {
      ...rotating,
      state: "retained",
      leader_cue: "none",
    });
    await copy(ff("1"), rotating);
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([ff("1")]);
    await conn
      .deleteFrom("coach_intake_sessions")
      .where("source_session_id", "like", "%cmr-%")
      .execute();
    await conn
      .deleteFrom("coach_rotating_classes")
      .where("id", "=", made.id)
      .execute();
  });

  it("a copy older than the reconcile's look-back is left as it was", async () => {
    const old = shiftDays(DATE, -130);
    await copy(nt("1"), { session_date: old });
    await copy(ff("1"), { session_date: old });
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([ff("1"), nt("1")]);
  });
});

describe("two notetaker copies of one class meeting", () => {
  it("the longer goes ahead, the earlier listed on a tie or a missing length", async () => {
    await copy(nt("1"), { duration_minutes: 30 });
    await copy(nt("2"), { duration_minutes: 60 });
    await settle();
    expect(await headOf(nt("1"), nt("2"))).toEqual([nt("2")]);

    await clear();
    await leaders();
    await copy(nt("1"), { duration_minutes: 60 });
    await copy(nt("2"), { duration_minutes: 60 });
    await settle();
    expect(await headOf(nt("1"), nt("2"))).toEqual([nt("1")]);

    await clear();
    await leaders();
    await copy(nt("1"));
    await copy(nt("2"), { duration_minutes: 60 });
    await settle();
    expect(await headOf(nt("1"), nt("2"))).toEqual([nt("1")]);
  });

  it("the shorter is superseded once the longer has a report, and goes ahead if the longer fails", async () => {
    await copy(nt("1"), { duration_minutes: 30 });
    await copy(nt("2"), { duration_minutes: 60 });
    await settle();
    await conn
      .updateTable("coach_intake_sessions")
      .set({ state: "retrieval_failed" })
      .where("source_session_id", "=", nt("2"))
      .execute();
    await settle();
    expect(await headOf(nt("1"))).toEqual([nt("1")]);

    await clear();
    await leaders();
    await copy(nt("1"), { duration_minutes: 30 });
    await copy(nt("2"), { duration_minutes: 60 });
    await settle();
    await reported(nt("2"));
    await settle();
    expect(await row(nt("1"))).toMatchObject({
      state: "duplicate",
      duplicate_of: nt("2"),
    });
  });

  it("when the shorter already has a report the later copy does not go ahead", async () => {
    await copy(nt("1"), { duration_minutes: 30 });
    await reported(nt("1"));
    await copy(nt("2"), { duration_minutes: 60 });
    await settle();
    expect(await headOf(nt("1"), nt("2"))).toEqual([nt("1")]);
    expect((await row(nt("2"))).state).toBe("duplicate");
  });
});

describe("which copies are one class meeting", () => {
  it("different classes on one date are both reported", async () => {
    await copy(ff("1"), { class_key: "class:cmr-1" });
    await copy(nt("1"), { class_key: "class:cmr-2" });
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([ff("1"), nt("1")]);
  });

  it("copies whose class cannot be established are both reported", async () => {
    await copy(ff("1"), { class_key: null });
    await copy(nt("1"), { class_key: null });
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([ff("1"), nt("1")]);
  });

  it("another leader's copy, and another date's, is a different class meeting", async () => {
    await copy(ff("1"), { coach_id: B });
    await copy(ff("2"), { session_date: shiftDays(DATE, -7) });
    await copy(nt("1"));
    await settle();
    expect(await headOf(ff("1"), ff("2"), nt("1"))).toEqual([
      ff("1"),
      ff("2"),
      nt("1"),
    ]);
  });

  it("a Fireflies copy with no notetaker copy is never held back by another Fireflies copy", async () => {
    await copy(ff("1"));
    await copy(ff("2"));
    await settle();
    expect(await headOf(ff("1"), ff("2"))).toEqual([ff("1"), ff("2")]);
  });
});

describe("re-attribution and the switch", () => {
  it("moving the copy a Fireflies copy waits for to another leader sends the Fireflies copy ahead", async () => {
    await copy(nt("1"));
    await copy(ff("1"));
    await settle();
    expect((await row(ff("1"))).fallback_of).toBe(nt("1"));
    await conn
      .updateTable("coach_intake_sessions")
      .set({ coach_id: B })
      .where("source_session_id", "=", nt("1"))
      .execute();
    await settle();
    expect(await headOf(ff("1"), nt("1"))).toEqual([ff("1"), nt("1")]);
  });

  it("moving the delivered copy of record away brings the superseded copy back", async () => {
    await copy(nt("1"));
    await copy(ff("1"));
    await settle();
    await reported(nt("1"), "delivered");
    await settle();
    expect((await row(ff("1"))).state).toBe("duplicate");
    await conn
      .updateTable("coach_intake_sessions")
      .set({ coach_id: B })
      .where("source_session_id", "=", nt("1"))
      .execute();
    await settle();
    expect(await row(ff("1"))).toMatchObject({
      state: "observed",
      fallback_of: null,
      duplicate_of: null,
    });
  });

  it("the admin's re-attribution of a copy onto a delivered class meeting supersedes it, whatever the copy's source", async () => {
    const made = await conn
      .insertInto("coach_classes")
      .values({
        name: "cmr class",
        coach_id: A,
        zoom_link: "https://zoom.example/cmr-a",
        notetaker: true,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const key = `class:${made.id}`;
    await copy(ff("1"), { class_key: key });
    await reported(ff("1"), "delivered");
    await copy(nt("1"), { coach_id: null, class_key: null });
    const moved = await new CoachService(Database).reattributeSession(
      nt("1"),
      A,
      null,
    );
    expect(moved.ok).toBe(true);
    expect(await row(nt("1"))).toMatchObject({
      coach_id: A,
      class_key: key,
      fallback_of: ff("1"),
      state: "duplicate",
      duplicate_of: ff("1"),
    });
    expect((await row(ff("1"))).state).toBe("delivered");
  });

  it("a copy assigned onto a delivered class meeting is superseded and sends nothing more", async () => {
    await copy(ff("1"));
    await reported(ff("1"), "delivered");
    await copy(nt("1"), { coach_id: null, class_key: null });
    await settle();
    expect((await row(nt("1"))).state).toBe("observed");
    await conn
      .updateTable("coach_intake_sessions")
      .set({ coach_id: A, class_key: KEY })
      .where("source_session_id", "=", nt("1"))
      .execute();
    await settle();
    expect(await row(nt("1"))).toMatchObject({
      state: "duplicate",
      duplicate_of: ff("1"),
    });
    expect((await row(ff("1"))).state).toBe("delivered");
  });

  it("the switch off: the Fireflies copy goes ahead and the notetaker copy with no report is superseded", async () => {
    await copy(nt("1"));
    await copy(ff("1"));
    await settle();
    await settle(false);
    expect(await headOf(ff("1"), nt("1"))).toEqual([ff("1")]);
    expect(await row(nt("1"))).toMatchObject({
      state: "duplicate",
      duplicate_of: ff("1"),
    });
  });

  it("the switch off: a notetaker-only copy is still reported", async () => {
    await copy(nt("1"));
    await settle(false);
    expect(await row(nt("1"))).toMatchObject({
      state: "observed",
      fallback_of: null,
    });
  });
});

describe("the admin swap", () => {
  const pair = async () => {
    await copy(nt("1"));
    await copy(ff("1"));
    await settle();
    await reported(nt("1"));
    await settle();
  };

  it("makes a superseded copy the copy of record while the report is held, keeping the former one's report unsent", async () => {
    await pair();
    expect(await swapCopyOfRecord(Database, ff("1"), { live: true })).toEqual({
      ok: true,
    });
    await settle();
    expect(await row(ff("1"))).toMatchObject({
      fallback_of: null,
      state: "observed",
      duplicate_of: null,
    });
    expect(await row(nt("1"))).toMatchObject({
      fallback_of: ff("1"),
      state: "scored",
    });
    expect((await row(nt("1"))).report_id).not.toBeNull();
    await reported(ff("1"));
    await settle();
    expect(await row(nt("1"))).toMatchObject({
      state: "duplicate",
      duplicate_of: ff("1"),
      superseded_from: "scored",
    });
  });

  it("the swapped-in copy failing makes the held report the class meeting's again", async () => {
    await pair();
    await swapCopyOfRecord(Database, ff("1"), { live: true });
    await settle();
    await conn
      .updateTable("coach_intake_sessions")
      .set({ state: "retrieval_failed" })
      .where("source_session_id", "=", ff("1"))
      .execute();
    await settle();
    expect(await row(nt("1"))).toMatchObject({
      fallback_of: null,
      state: "scored",
    });
  });

  it("is refused once a leader can see the report, naming that copy", async () => {
    await pair();
    await conn
      .updateTable("coach_intake_sessions")
      .set({ published: true })
      .where("source_session_id", "=", nt("1"))
      .execute();
    expect(await swapCopyOfRecord(Database, ff("1"), { live: true })).toEqual({
      ok: false,
      refusal: "shown-to-leader",
      copyOfRecord: nt("1"),
    });
  });

  it("is refused after delivery", async () => {
    await pair();
    await conn
      .updateTable("coach_intake_sessions")
      .set({ state: "delivered" })
      .where("source_session_id", "=", nt("1"))
      .execute();
    expect(await swapCopyOfRecord(Database, ff("1"), { live: true })).toEqual({
      ok: false,
      refusal: "shown-to-leader",
      copyOfRecord: nt("1"),
    });
  });

  it("refuses to swap in a notetaker copy while the switch is off, and the copy of record itself", async () => {
    await copy(ff("1"), { duration_minutes: 100 });
    await copy(nt("1"), { duration_minutes: 10 });
    await settle();
    expect(await swapCopyOfRecord(Database, nt("1"), { live: false })).toEqual({
      ok: false,
      refusal: "notetaker-off",
    });
    expect(await swapCopyOfRecord(Database, ff("1"), { live: true })).toEqual({
      ok: false,
      refusal: "copy-of-record",
      copyOfRecord: ff("1"),
    });
    expect(await swapCopyOfRecord(Database, nt("1"), { live: true })).toEqual({
      ok: true,
    });
  });

  it("lists every swappable copy in the Duplicates view, with whether it can be swapped in", async () => {
    await pair();
    const service = new CoachService(Database);
    const listed = (await service.uploads().likelyDuplicates()).find(
      (d) => d.sourceSessionId === ff("1"),
    );
    expect(listed).toMatchObject({
      source: "bot",
      against: "another-copy",
      duplicateOf: nt("1"),
      canScoreInstead: true,
      canDismiss: true,
    });
    await conn
      .updateTable("coach_intake_sessions")
      .set({ state: "retained" })
      .where("source_session_id", "=", ff("1"))
      .execute();
    expect(
      (await service.uploads().likelyDuplicates()).find(
        (d) => d.sourceSessionId === ff("1"),
      )?.canDismiss,
    ).toBe(false);
    await conn
      .updateTable("coach_intake_sessions")
      .set({ published: true })
      .where("source_session_id", "=", nt("1"))
      .execute();
    expect(
      (await service.uploads().likelyDuplicates()).find(
        (d) => d.sourceSessionId === ff("1"),
      )?.canScoreInstead,
    ).toBe(false);
  });

  it("is refused as a superseded copy's release, requeue and re-share, naming the copy of record", async () => {
    await pair();
    await reported(ff("1"), "duplicate");
    await conn
      .updateTable("coach_intake_sessions")
      .set({ state: "duplicate" })
      .where("source_session_id", "=", ff("1"))
      .execute();
    const service = new CoachService(Database);
    expect(
      await service.releaseHeldReport(
        `cmr-${ff("1").replace(/[^a-z0-9]/gi, "")}`,
      ),
    ).toMatchObject({
      delivered: false,
      refusal: "superseded",
      copyOfRecord: nt("1"),
    });
    expect(await service.requeuePipelineFailure(ff("1"))).toEqual({
      supersededBy: nt("1"),
    });
    const mailer = { sendEmail: async () => ({ delivered: true }) };
    process.env[COACH_PIPELINE_LIVE] = "true";
    try {
      expect(
        await new CoachReshareService(Database, mailer as never).send(ff("1")),
      ).toEqual({
        sent: false,
        refusal: "superseded",
        copyOfRecord: nt("1"),
      });
    } finally {
      Reflect.deleteProperty(process.env, COACH_PIPELINE_LIVE);
    }
  });
});

describe("a Fireflies copy waits for the notetaker's", () => {
  const classFor = async (slug: string, notetaker: boolean, zoom = slug) => {
    const made = await conn
      .insertInto("coach_classes")
      .values({
        name: `${slug} class`,
        coach_id: slug,
        zoom_link: `https://zoom.example/${zoom}`,
        notetaker,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return `class:${made.id}`;
  };
  const tie = (link: string | null = null) =>
    tieWaitingCopies(Database, {
      holdHours: 6,
      linkOf: async () => link,
      classKeyOf: (session) =>
        botClassKey(conn as unknown as CoachReportsWriter, session),
    });

  it("is held for the hold window, and counts as observed", async () => {
    await classFor(A, true);
    await copy(ff("1"), {
      class_key: null,
      observed_at: "2026-12-11 10:00:00",
    });
    expect(await tie()).toBe(1);
    const waiting = await row(ff("1"));
    expect(waiting.class_key).toMatch(/^class:/);
    expect(waiting.waiting_until?.toISOString()).toBe(
      "2026-12-11T16:00:00.000Z",
    );
    expect(waiting.state).toBe("observed");
  });

  it("is never held past the end of its session's month", async () => {
    await classFor(A, true);
    await copy(ff("1"), {
      class_key: null,
      session_date: "2026-11-30",
      observed_at: "2026-12-01 05:30:00",
    });
    await tie();
    expect((await row(ff("1"))).waiting_until?.toISOString()).toBe(
      "2026-12-01T06:00:00.000Z",
    );
  });

  it("does not wait when the leader has no class the notetaker joins", async () => {
    await classFor(A, false);
    await copy(ff("1"), { class_key: null });
    expect(await tie()).toBe(0);
    const row1 = await row(ff("1"));
    expect(row1.waiting_until).toBeNull();
    expect(row1.class_key).toMatch(/^class:/);
  });

  it("does not wait when no class can be established for it", async () => {
    await classFor(A, true);
    await classFor(A, true);
    await copy(ff("1"), { class_key: null });
    expect(await tie()).toBe(0);
    expect((await row(ff("1"))).waiting_until).toBeNull();
  });

  it("is tied by the link of its meeting when the leader has two classes", async () => {
    await classFor(A, true, "one");
    await classFor(A, false, "two");
    await copy(ff("1"), { class_key: null });
    expect(await tie()).toBe(0);
    expect((await row(ff("1"))).class_key).toBeNull();
    expect(await tie("https://zoom.example/one")).toBe(1);
    expect((await row(ff("1"))).waiting_until).not.toBeNull();
    await copy(ff("2"), { class_key: null });
    expect(await tie("https://zoom.example/two")).toBe(0);
    expect((await row(ff("2"))).waiting_until).toBeNull();
  });

  it("is held once: a second pass leaves the first window as it was", async () => {
    await classFor(A, true);
    await copy(ff("1"), { class_key: null });
    await tie();
    const first = (await row(ff("1"))).waiting_until;
    await tie();
    expect((await row(ff("1"))).waiting_until).toEqual(first);
  });
});
