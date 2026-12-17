import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { db as Database } from "database";

import type { RetainResult } from "./coach-archive.service";
import { reconcileClassMeetings } from "./coach-class-meeting";
import { COACH_PIPELINE_LIVE } from "./coach-cutover";
import { runCoachIntakeTick } from "./coach-intake.worker";
import { NOTETAKER_URL } from "./coach-notetaker";
import { alertNotetakerFailures } from "./coach-notetaker-alert.service";
import { CoachNotetakerIntakeService } from "./coach-notetaker-intake.service";
import { runNotetakerRetrieval } from "./coach-notetaker-retrieval.worker";
import { CoachReshareService } from "./coach-reshare.service";
import {
  CoachRetrievalService,
  RETRIEVAL_ATTEMPT_LIMIT,
} from "./coach-retrieval.service";
import { CoachService } from "./coach.service";
import type {
  FirefliesClient,
  FirefliesDetailClient,
  FirefliesTranscript,
} from "./fireflies.client";
import {
  COACH_NOTETAKER_ALERT_EMAIL,
  COACH_NOTETAKER_HOLD_HOURS,
  COACH_NOTETAKER_LIVE,
  COACH_NOTETAKER_SHADOW,
  COACH_NOTETAKER_SINCE,
  NOTETAKER_EXPORT_TOKEN,
  notetakerAlertEmail,
  notetakerHoldHours,
  notetakerLiveConfig,
} from "./notetaker-settings";

const conn = Database.getOrCreateConnection();
const LEADER = "ntl-leader";
const OTHER = "ntl-other";
const ENV = [
  "FIREFLIES_API_KEY",
  COACH_NOTETAKER_LIVE,
  COACH_NOTETAKER_SHADOW,
  NOTETAKER_URL,
  NOTETAKER_EXPORT_TOKEN,
  COACH_NOTETAKER_SINCE,
  COACH_NOTETAKER_HOLD_HOURS,
  COACH_NOTETAKER_ALERT_EMAIL,
  COACH_PIPELINE_LIVE,
];

const LIVE_ON = {
  [COACH_NOTETAKER_LIVE]: "true",
  [NOTETAKER_URL]: "https://notetaker.example",
  [NOTETAKER_EXPORT_TOKEN]: "export-token",
  [COACH_NOTETAKER_SINCE]: "2026-12-01",
};

async function withEnv<T>(
  values: Record<string, string>,
  body: () => Promise<T>,
) {
  const saved = Object.fromEntries(ENV.map((n) => [n, process.env[n]]));
  for (const n of ENV) Reflect.deleteProperty(process.env, n);
  Object.assign(process.env, values);
  try {
    return await body();
  } finally {
    for (const n of ENV)
      if (saved[n] === undefined) Reflect.deleteProperty(process.env, n);
      else process.env[n] = saved[n];
  }
}

async function clear() {
  await conn
    .deleteFrom("coach_intake_sessions")
    .where("source_session_id", "like", "%ntl-%")
    .execute();
  await conn
    .deleteFrom("coach_classes")
    .where("coach_id", "in", [LEADER, OTHER])
    .execute();
  await conn
    .deleteFrom("coach_admins")
    .where("email", "like", "ntl-%")
    .execute();
  await conn
    .deleteFrom("coach_reports")
    .where("coach_id", "in", [LEADER, OTHER])
    .execute();
  await conn
    .deleteFrom("coach_leaders")
    .where("slug", "in", [LEADER, OTHER])
    .execute();
}

async function leaders() {
  for (const [slug, title] of [
    [LEADER, "harbor live study"],
    [OTHER, "summit live study"],
  ])
    await conn
      .insertInto("coach_leaders")
      .values({
        slug,
        email: `${slug}@example.test`,
        name: slug,
        title_match: [title],
        created_at: "2026-01-01 00:00:00",
      })
      .execute();
}

async function classOf(slug: string, notetaker = true) {
  const made = await conn
    .insertInto("coach_classes")
    .values({
      name: `${slug} class`,
      coach_id: slug,
      zoom_link: `https://zoom.example/${slug}`,
      notetaker,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return made.id;
}

class Listed implements FirefliesClient {
  constructor(private readonly items: FirefliesTranscript[]) {}
  async listTranscripts() {
    return this.items;
  }
}

const exported = (
  bot: string,
  over: Partial<FirefliesTranscript> = {},
): FirefliesTranscript => ({
  id: `notetaker:ntl-${bot}`,
  title: "Harbor Live Study, week 3",
  host_email: null,
  organizer_email: null,
  dateString: "2026-12-10T01:00:00.000Z",
  duration: 60,
  ...over,
});

const row = (id: string) =>
  conn
    .selectFrom("coach_intake_sessions")
    .selectAll()
    .where("source_session_id", "=", id)
    .executeTakeFirstOrThrow();

const poll = (
  items: FirefliesTranscript[],
  since: string | null = "2026-12-01",
) =>
  new CoachNotetakerIntakeService(
    Database,
    new Listed(items),
    since,
    true,
  ).poll();

beforeEach(async () => {
  await clear();
  await leaders();
  await conn
    .insertInto("coach_intake_sessions")
    .values({
      source_session_id: "ff-ntl-floor",
      source: "bot",
      coach_id: LEADER,
      matched_by: "title_match",
      title: "t",
      session_date: "2026-12-01",
      observed_at: "2026-12-01 12:00:00",
      state: "delivered",
    })
    .execute();
});
afterEach(clear);

describe("the live switch needs the shadow's settings and a start date", () => {
  it("is off unless it is true and fully configured, and says why on every run when it is not", async () => {
    expect(await withEnv({}, async () => notetakerLiveConfig())).toBeNull();
    const { [COACH_NOTETAKER_SINCE]: _since, ...noSince } = LIVE_ON;
    const lines: string[] = [];
    const log = console.error;
    console.error = (line: string) => lines.push(line);
    try {
      expect(
        await withEnv(noSince, async () => notetakerLiveConfig()),
      ).toBeNull();
      expect(
        await withEnv(noSince, async () => notetakerLiveConfig()),
      ).toBeNull();
    } finally {
      console.error = log;
    }
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(COACH_NOTETAKER_SINCE);
    expect(
      await withEnv(LIVE_ON, async () => notetakerLiveConfig()),
    ).toMatchObject({ since: "2026-12-01" });
  });

  it("the hold window defaults to 6 hours, and an unreadable one falls back to it", async () => {
    for (const bad of ["", "abc", "0", "-3"])
      expect(
        await withEnv({ [COACH_NOTETAKER_HOLD_HOURS]: bad }, async () =>
          notetakerHoldHours(),
        ),
      ).toBe(6);
    expect(
      await withEnv({ [COACH_NOTETAKER_HOLD_HOURS]: "12" }, async () =>
        notetakerHoldHours(),
      ),
    ).toBe(12);
  });

  it("the alert address must read as an address", async () => {
    expect(
      await withEnv(
        { [COACH_NOTETAKER_ALERT_EMAIL]: "not an address" },
        async () => notetakerAlertEmail(),
      ),
    ).toBeNull();
    expect(
      await withEnv(
        { [COACH_NOTETAKER_ALERT_EMAIL]: " Ops@Example.test " },
        async () => notetakerAlertEmail(),
      ),
    ).toBe("ops@example.test");
  });
});

describe("live intake records sessions of record", () => {
  it("records a session that is not a shadow, held in the parallel run until the pipeline is live", async () => {
    await withEnv({}, async () => {
      await poll([exported("a")]);
    });
    expect(await row("notetaker:ntl-a")).toMatchObject({
      source: "notetaker",
      shadow: false,
      parallel_run: true,
      coach_id: LEADER,
      state: "observed",
    });
    await withEnv({ [COACH_PIPELINE_LIVE]: "true" }, async () => {
      await poll([exported("b")]);
    });
    expect(await row("notetaker:ntl-b")).toMatchObject({
      shadow: false,
      parallel_run: false,
    });
  });

  it("polling the same session twice records it once", async () => {
    await withEnv({}, async () => {
      await poll([exported("twice")]);
      await poll([exported("twice")]);
    });
    const rows = await Database.getOrCreateConnection()
      .selectFrom("coach_intake_sessions")
      .select("source_session_id")
      .where("source_session_id", "=", "notetaker:ntl-twice")
      .execute();
    expect(rows).toHaveLength(1);
  });

  it("the class a session names decides its leader over its title, and its key", async () => {
    const classId = await classOf(OTHER);
    await withEnv({ [COACH_PIPELINE_LIVE]: "true" }, async () => {
      await poll([exported("c", { classId })]);
    });
    expect(await row("notetaker:ntl-c")).toMatchObject({
      coach_id: OTHER,
      matched_by: "name",
      class_key: `class:${classId}`,
    });
  });

  it("a session before the start date is left out, and a shadow recorded earlier stays a shadow", async () => {
    await conn
      .insertInto("coach_intake_sessions")
      .values({
        source_session_id: "notetaker:ntl-old",
        source: "notetaker",
        shadow: true,
        coach_id: LEADER,
        matched_by: "title_match",
        title: "t",
        session_date: "2026-12-10",
      })
      .execute();
    const result = await withEnv({ [COACH_PIPELINE_LIVE]: "true" }, () =>
      poll([
        exported("old"),
        exported("early", { dateString: "2026-11-20T01:00:00.000Z" }),
      ]),
    );
    expect(result).toMatchObject({
      observed: 0,
      alreadySeen: 1,
      beforeSince: 1,
    });
    expect((await row("notetaker:ntl-old")).shadow).toBe(true);
  });

  it("a class meeting the host already reported is a likely duplicate of that report", async () => {
    await conn
      .insertInto("coach_reports")
      .values({
        id: "ntl-host-report",
        coach_id: LEADER,
        session_date: "2026-12-09",
        source_session_id: `legacy:${LEADER}:2026-12-09`,
        legacy_ids: [],
        summary: {},
        metrics: {},
        body: {},
      })
      .execute();
    await withEnv({ [COACH_PIPELINE_LIVE]: "true" }, async () => {
      await poll([exported("host")]);
    });
    expect(await row("notetaker:ntl-host")).toMatchObject({
      state: "duplicate",
      duplicate_of: "ntl-host-report",
    });
  });
});

describe("live intake applies the date floor Fireflies intake uses", () => {
  const hostReport = (date: string) =>
    conn
      .insertInto("coach_reports")
      .values({
        id: `ntl-host-${date}`,
        coach_id: LEADER,
        session_date: date,
        source_session_id: `legacy:${LEADER}:${date}`,
        legacy_ids: [],
        summary: {},
        metrics: {},
        body: {},
      })
      .execute();

  it("a session older than the first session Fireflies intake saw is left out", async () => {
    const result = await withEnv({}, () =>
      poll([exported("old", { dateString: "2020-01-01T01:00:00.000Z" })], null),
    );
    expect(result).toMatchObject({ observed: 0, floorSkipped: 1 });
  });

  it("a session not after the host's newest report for the leader is left out, a later one is recorded", async () => {
    await hostReport("2026-12-12");
    const result = await withEnv({}, () =>
      poll([
        exported("before", { dateString: "2026-12-10T01:00:00.000Z" }),
        exported("after", { dateString: "2026-12-14T01:00:00.000Z" }),
      ]),
    );
    expect(result).toMatchObject({ observed: 1, floorSkipped: 1 });
    expect((await row("notetaker:ntl-after")).state).toBe("observed");
  });

  it("during the parallel run a class meeting the host reported is recorded, not marked a duplicate", async () => {
    await hostReport("2026-12-09");
    await withEnv({}, async () => {
      await poll([exported("same")]);
    });
    expect(await row("notetaker:ntl-same")).toMatchObject({
      state: "observed",
      duplicate_of: null,
      parallel_run: true,
    });
  });

  it("one export that cannot be recorded does not stop the ones after it", async () => {
    const result = await withEnv({ [COACH_PIPELINE_LIVE]: "true" }, () =>
      poll([
        exported("bad", { classId: "12" }),
        exported("good", { dateString: "2026-12-11T01:00:00.000Z" }),
      ]),
    );
    expect(result.observed).toBe(2);
    expect((await row("notetaker:ntl-bad")).coach_id).toBe(LEADER);
  });
});

describe("a notetaker session is retrieved on the run that observes it", () => {
  it("the tick lists and observes it and starts its retrieval, which fetches it, counted as the live notetaker's own", async () => {
    const log: string[] = [];
    const gateway: FirefliesDetailClient = {
      listTranscripts: async () => {
        log.push("list");
        return [exported("tick")];
      },
      getTranscript: async (id) => {
        log.push(`get:${id}`);
        return null;
      },
    };
    const runs: unknown[] = [];
    const { result, retrieval } = await withEnv(
      { ...LIVE_ON, [COACH_PIPELINE_LIVE]: "true" },
      async () => ({
        result: await runCoachIntakeTick({
          notetakerClient: () => gateway,
          startRetrieval: async () => {
            log.push("retrieval:start");
          },
          pipeline: () => ({
            run: async (opts = {}) => {
              runs.push(opts);
              return [];
            },
          }),
        }),
        retrieval: await runNotetakerRetrieval(() => gateway),
      }),
    );
    expect(log).toEqual(["list", "retrieval:start", "get:notetaker:ntl-tick"]);
    expect(result.live).toMatchObject({ observed: 1 });
    expect(retrieval.live?.attempted).toBe(1);
    expect(result.notetaker).toBeUndefined();
    expect(runs).toEqual([{ uploadsOnly: true, includeNotetaker: true }]);
  });

  it("with the switch turned off, a copy recorded while it was on is still retrieved, and nothing new is observed", async () => {
    await conn
      .insertInto("coach_intake_sessions")
      .values({
        source_session_id: "notetaker:ntl-left",
        source: "notetaker",
        coach_id: LEADER,
        matched_by: "title_match",
        title: "t",
        session_date: "2026-12-10",
        parallel_run: false,
      })
      .execute();
    const log: string[] = [];
    const gateway: FirefliesDetailClient = {
      listTranscripts: async () => {
        log.push("list");
        return [exported("fresh")];
      },
      getTranscript: async (id) => {
        log.push(`get:${id}`);
        return null;
      },
    };
    const off = {
      [NOTETAKER_URL]: "https://notetaker.example",
      [NOTETAKER_EXPORT_TOKEN]: "export-token",
      [COACH_NOTETAKER_SINCE]: "2026-12-01",
    };
    const result = await withEnv(off, async () => {
      const tick = await runCoachIntakeTick({
        notetakerClient: () => gateway,
        startRetrieval: async () => {
          log.push("retrieval:start");
        },
        pipeline: () => ({ run: async () => [] }),
      });
      await runNotetakerRetrieval(() => gateway);
      return tick;
    });
    expect(log).toEqual(["retrieval:start", "get:notetaker:ntl-left"]);
    expect(result.live).toBeUndefined();
  });
});

class FakeArchive {
  constructor(private readonly outcome: RetainResult) {}
  async retain() {
    return this.outcome;
  }
}
const FAILS: RetainResult = { retained: false, reason: "retrieval-failed" };

describe("a copy that cannot be retrieved for good", () => {
  const seed = (id: string, over: Record<string, unknown> = {}) =>
    conn
      .insertInto("coach_intake_sessions")
      .values({
        source_session_id: id,
        source: id.startsWith("notetaker:") ? "notetaker" : "bot",
        coach_id: LEADER,
        matched_by: "title_match",
        title: "t",
        session_date: "2026-12-10",
        state: "held",
        retry_count: RETRIEVAL_ATTEMPT_LIMIT - 1,
        parallel_run: false,
        class_key: "class:ntl-1",
        ...over,
      })
      .execute();

  it("a notetaker copy fails with its reason, asks no leader to re-share, and is listed for admins with no action", async () => {
    await seed("notetaker:ntl-fail");
    const result = await new CoachRetrievalService(
      Database,
      new FakeArchive(FAILS),
      "notetaker",
    ).sweep();
    expect(result.failed).toBe(1);
    expect(await row("notetaker:ntl-fail")).toMatchObject({
      state: "retrieval_failed",
      reshare_requested_at: null,
    });
    expect((await row("notetaker:ntl-fail")).hold_reason).toContain(
      "could not be retrieved",
    );
    const listed = (
      await new CoachService(Database).listPipelineFailures()
    ).sessions.find((s) => s.sourceSessionId === "notetaker:ntl-fail");
    expect(listed).toMatchObject({ state: "retrieval_failed", action: null });
  });

  it("an admin's re-share send for a live notetaker copy is refused", async () => {
    await seed("notetaker:ntl-send", { state: "retrieval_failed" });
    await withEnv({ [COACH_PIPELINE_LIVE]: "true" }, async () => {
      expect(
        await new CoachReshareService(Database, {
          sendEmail: async () => ({ delivered: true }),
        } as never).send("notetaker:ntl-send"),
      ).toEqual({ sent: false, refusal: "not-pending" });
    });
  });

  it("a Fireflies copy whose class meeting has a notetaker copy asks no leader to re-share; one without does", async () => {
    await seed("ff-ntl-1", { fallback_of: "notetaker:ntl-1" });
    await seed("notetaker:ntl-1", { state: "observed", retry_count: 0 });
    await seed("ff-ntl-2", {
      session_date: "2026-12-03",
      class_key: "class:ntl-2",
    });
    await new CoachRetrievalService(Database, new FakeArchive(FAILS)).sweep();
    expect((await row("ff-ntl-1")).reshare_requested_at).toBeNull();
    expect((await row("ff-ntl-2")).reshare_requested_at).not.toBeNull();
  });

  it("a Fireflies copy that failed beside a notetaker copy is asked about once that copy ends without a report", async () => {
    await seed("ff-ntl-1", { state: "retrieval_failed" });
    await seed("notetaker:ntl-1", { state: "observed", retry_count: 0 });
    await conn
      .updateTable("coach_intake_sessions")
      .set({ fallback_of: "notetaker:ntl-1" })
      .where("source_session_id", "=", "ff-ntl-1")
      .execute();
    await new CoachRetrievalService(Database, new FakeArchive(FAILS)).sweep();
    expect((await row("ff-ntl-1")).reshare_requested_at).toBeNull();
    await conn
      .updateTable("coach_intake_sessions")
      .set({ state: "retrieval_failed" })
      .where("source_session_id", "=", "notetaker:ntl-1")
      .execute();
    await reconcileClassMeetings(Database, { live: true });
    await new CoachRetrievalService(Database, new FakeArchive(FAILS)).sweep();
    expect((await row("ff-ntl-1")).reshare_requested_at).not.toBeNull();
    await withEnv({ [COACH_PIPELINE_LIVE]: "true" }, async () => {
      expect(
        await new CoachReshareService(Database, {
          sendEmail: async () => ({ delivered: true }),
        } as never).send("ff-ntl-1"),
      ).toMatchObject({ sent: true });
    });
  });

  it("a Fireflies copy that goes ahead with a notetaker copy as its fallback asks no leader either", async () => {
    await seed("ff-ntl-1", { state: "held" });
    await seed("notetaker:ntl-1", {
      state: "observed",
      retry_count: 0,
      fallback_of: "ff-ntl-1",
    });
    await new CoachRetrievalService(Database, new FakeArchive(FAILS)).sweep();
    expect((await row("ff-ntl-1")).reshare_requested_at).toBeNull();
  });

  it("a copy waiting for the notetaker's is not retrieved until the wait ends", async () => {
    await seed("ff-ntl-wait", {
      state: "observed",
      retry_count: 0,
      waiting_until: new Date(Date.now() + 3_600_000),
    });
    expect(
      (
        await new CoachRetrievalService(
          Database,
          new FakeArchive(FAILS),
        ).sweep()
      ).attempted,
    ).toBe(0);
    await conn
      .updateTable("coach_intake_sessions")
      .set({ waiting_until: new Date(Date.now() - 1000) })
      .where("source_session_id", "=", "ff-ntl-wait")
      .execute();
    expect(
      (
        await new CoachRetrievalService(
          Database,
          new FakeArchive(FAILS),
        ).sweep()
      ).attempted,
    ).toBe(1);
  });
});

describe("the operator alert", () => {
  class Mailer {
    sent: Array<{ to: string; text: string }> = [];
    async sendEmail(data: { to: { email: string }; text?: string }) {
      this.sent.push({ to: data.to.email, text: data.text ?? "" });
      return { delivered: true };
    }
  }
  const failed = (id: string, over: Record<string, unknown> = {}) =>
    conn
      .insertInto("coach_intake_sessions")
      .values({
        source_session_id: id,
        source: "notetaker",
        coach_id: LEADER,
        matched_by: "title_match",
        title: "t",
        session_date: "2026-12-10",
        state: "retrieval_failed",
        class_key: "class:7",
        hold_reason:
          "the notetaker's recording could not be retrieved after 6 attempts (no-video)",
        ...over,
      })
      .execute();

  it("goes once to the operator and the admins with the session, class, date and reason, and no leader's name", async () => {
    await conn
      .insertInto("coach_admins")
      .values({ email: "ntl-admin@example.test" })
      .execute();
    await failed("notetaker:ntl-x");
    const mailer = new Mailer();
    const run = () =>
      withEnv({ [COACH_NOTETAKER_ALERT_EMAIL]: "ops@example.test" }, () =>
        alertNotetakerFailures(Database, mailer as never),
      );
    expect(await run()).toMatchObject({ alerted: 1 });
    const mine = mailer.sent.filter((m) => m.text.includes("notetaker:ntl-x"));
    expect(mine.map((m) => m.to)).toContain("ops@example.test");
    expect(mine.map((m) => m.to)).toContain("ntl-admin@example.test");
    for (const m of mine) {
      expect(m.text).toContain("class:7");
      expect(m.text).toContain("2026-12-10");
      expect(m.text).toContain("no-video");
      expect(m.text).not.toContain(LEADER);
    }
    const before = mailer.sent.length;
    await run();
    expect(mailer.sent.length).toBe(before);
  });

  it("is not sent for a shadow session, and a missing address is logged while the admins still hear", async () => {
    await conn
      .insertInto("coach_admins")
      .values({ email: "ntl-admin@example.test" })
      .execute();
    await failed("notetaker:ntl-shadow", { shadow: true });
    await failed("notetaker:ntl-live", {
      state: "scoring_failed",
      hold_reason: null,
    });
    const mailer = new Mailer();
    const lines: string[] = [];
    const log = console.error;
    console.error = (line: string) => lines.push(String(line));
    try {
      await withEnv({}, () =>
        alertNotetakerFailures(Database, mailer as never),
      );
    } finally {
      console.error = log;
    }
    expect(lines.some((l) => l.includes(COACH_NOTETAKER_ALERT_EMAIL))).toBe(
      true,
    );
    const texts = mailer.sent.map((m) => m.text).join("\n");
    expect(texts).toContain("notetaker:ntl-live");
    expect(texts).toContain("scoring failed");
    expect(texts).not.toContain("notetaker:ntl-shadow");
    expect((await row("notetaker:ntl-shadow")).alerted_at).toBeNull();
  });
});
