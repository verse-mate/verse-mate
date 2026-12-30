import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { db as Database } from "database";

import type { RetainResult } from "./coach-archive.service";
import {
  CoachRetrievalService,
  RETRIEVAL_ATTEMPT_LIMIT,
} from "./coach-retrieval.service";
import { NOTETAKER_SOURCE } from "./coach-session-state";

const conn = Database.getOrCreateConnection();
const COACH = "retrieval-coach";

/**
 * Stands in for the archive: answers whatever the test queues up, and honours
 * the part of the real contract this service depends on, a successful retain
 * moves the session to `retained` (the archive owns that transition, not the
 * retrieval sweep). A double that skipped it would let the sweep look correct
 * while production disagreed.
 */
class FakeArchive {
  calls = 0;
  constructor(private results: RetainResult[]) {}
  async retain(sourceSessionId: string): Promise<RetainResult> {
    this.calls += 1;
    const outcome = this.results.shift() ?? {
      retained: false,
      reason: "retrieval-failed" as const,
    };
    if (outcome.retained) {
      await conn
        .updateTable("coach_intake_sessions")
        .set({ state: "retained" })
        .where("source_session_id", "=", sourceSessionId)
        .execute();
    }
    return outcome;
  }
}

async function seed(id: string, over: Record<string, unknown> = {}) {
  await conn
    .insertInto("coach_intake_sessions")
    .values({
      source_session_id: id,
      coach_id: COACH,
      matched_by: "title_match",
      title: "Session",
      session_date: "2026-08-22",
      state: "observed",
      ...over,
    })
    .execute();
}

async function row(id: string) {
  return conn
    .selectFrom("coach_intake_sessions")
    .selectAll()
    .where("source_session_id", "=", id)
    .executeTakeFirstOrThrow();
}

async function clear() {
  await conn
    .deleteFrom("coach_intake_sessions")
    .where("coach_id", "=", COACH)
    .execute();
}

function service(results: RetainResult[]) {
  const archive = new FakeArchive(results);
  return { svc: new CoachRetrievalService(Database, archive as any), archive };
}

describe("a session whose video is not ready is HELD, not failed", () => {
  beforeEach(clear);
  afterEach(clear);

  it("the first miss holds the session and counts the attempt", async () => {
    await seed("ff-1");
    const { svc } = service([{ retained: false, reason: "no-video" }]);

    await svc.sweep();
    const r = await row("ff-1");
    expect(r.state).toBe("held");
    expect(r.retry_count).toBe(1);
    // No report can exist yet: no report at all without retained material.
    expect(r.report_id).toBeNull();
  });

  it("retrieval succeeding on a later attempt produces the report path normally", async () => {
    await seed("ff-1");
    const { svc, archive } = service([
      { retained: false, reason: "no-video" },
      { retained: true, recordingBytes: 10 },
    ]);

    await svc.sweep();
    expect((await row("ff-1")).state).toBe("held");
    await svc.sweep();

    const r = await row("ff-1");
    expect(r.state).toBe("retained");
    expect(archive.calls).toBe(2);
  });

  it("at the stated limit the session becomes a retrieval FAILURE with a pending re-share", async () => {
    await seed("ff-1");
    const { svc } = service(
      Array.from({ length: RETRIEVAL_ATTEMPT_LIMIT }, () => ({
        retained: false as const,
        reason: "retrieval-failed" as const,
      })),
    );

    for (let i = 0; i < RETRIEVAL_ATTEMPT_LIMIT; i += 1) await svc.sweep();

    const r = await row("ff-1");
    expect(r.retry_count).toBe(RETRIEVAL_ATTEMPT_LIMIT);
    expect(r.state).toBe("retrieval_failed");
    expect(r.reshare_requested_at).toBeTruthy();
    expect(r.reshare_resolved_at).toBeNull();
  });

  it("a failed session is NOT retried forever, the sweep leaves it alone", async () => {
    await seed("ff-1", {
      state: "retrieval_failed",
      retry_count: RETRIEVAL_ATTEMPT_LIMIT,
      reshare_requested_at: new Date(),
    });
    const { svc, archive } = service([{ retained: true }]);

    await svc.sweep();
    expect(archive.calls).toBe(0);
    expect((await row("ff-1")).state).toBe("retrieval_failed");
  });

  it("a provider refusing to serve the bytes, download disabled, is the same failure path", async () => {
    // The system never works around a provider-side restriction; it retries to
    // the stated limit and then asks the leader to re-share.
    await seed("ff-1");
    const { svc } = service(
      Array.from({ length: RETRIEVAL_ATTEMPT_LIMIT }, () => ({
        retained: false as const,
        reason: "retrieval-failed" as const,
      })),
    );
    for (let i = 0; i < RETRIEVAL_ATTEMPT_LIMIT; i += 1) await svc.sweep();
    expect((await row("ff-1")).reshare_requested_at).toBeTruthy();
  });
});

describe("a pending re-share is visible, and there is a way back in", () => {
  beforeEach(clear);
  afterEach(clear);

  it("pending requests are listable for an admin surface", async () => {
    await seed("ff-1", {
      state: "retrieval_failed",
      retry_count: RETRIEVAL_ATTEMPT_LIMIT,
      reshare_requested_at: new Date(),
    });
    await seed("ff-2");
    const { svc } = service([]);

    const pending = await svc.pendingReshares();
    expect(pending.map((p) => p.sourceSessionId)).toEqual(["ff-1"]);
  });

  it("a resolved request re-enters retrieval and is not listed again", async () => {
    await seed("ff-1", {
      state: "retrieval_failed",
      retry_count: RETRIEVAL_ATTEMPT_LIMIT,
      reshare_requested_at: new Date(),
    });
    const { svc, archive } = service([{ retained: true }]);

    await svc.resolveReshare("ff-1");
    const r = await row("ff-1");
    expect(r.reshare_resolved_at).toBeTruthy();
    expect(r.state).toBe("observed");
    // The counter resets, or the session would fail again on its next attempt.
    expect(r.retry_count).toBe(0);
    expect(await svc.pendingReshares()).toEqual([]);

    // …and the next sweep picks it up.
    await svc.sweep();
    expect(archive.calls).toBe(1);
    expect((await row("ff-1")).state).toBe("retained");
  });

  it("the re-shared recording produces NO duplicate, it is the same source session", async () => {
    // Intake idempotence does the work: the session keeps its id, so whatever
    // report it produces upserts on the same natural key (task 2.4).
    await seed("ff-1", {
      state: "retrieval_failed",
      retry_count: RETRIEVAL_ATTEMPT_LIMIT,
      reshare_requested_at: new Date(),
    });
    const { svc } = service([{ retained: true }]);

    await svc.resolveReshare("ff-1");
    await svc.sweep();

    const all = await conn
      .selectFrom("coach_intake_sessions")
      .select("source_session_id")
      .where("coach_id", "=", COACH)
      .execute();
    expect(all.length).toBe(1);
    expect(all[0].source_session_id).toBe("ff-1");
  });

  it("resolving an unknown session changes nothing", async () => {
    const { svc } = service([]);
    expect(await svc.resolveReshare("nope")).toBe(false);
  });
});

describe("the notetaker shadow is swept apart from the bot", () => {
  beforeEach(clear);
  afterEach(clear);

  class Recording {
    ids: string[] = [];
    async retain(id: string): Promise<RetainResult> {
      this.ids.push(id);
      return { retained: false, reason: "retrieval-failed" };
    }
  }
  const shadow = (id: string, over: Record<string, unknown> = {}) =>
    seed(id, {
      source: "notetaker",
      shadow: true,
      parallel_run: true,
      ...over,
    });

  it("the bot's sweep never hands a notetaker id to the Fireflies archive, and the shadow's sweep takes only its own", async () => {
    await seed("ff-1");
    await shadow("notetaker:bot_ret1");

    const bot = new Recording();
    await new CoachRetrievalService(Database, bot).sweep();
    expect(bot.ids).toContain("ff-1");
    expect(bot.ids.filter((id) => id.startsWith("notetaker:"))).toEqual([]);

    const notetaker = new Recording();
    await new CoachRetrievalService(
      Database,
      notetaker,
      NOTETAKER_SOURCE,
      undefined,
      true,
    ).sweep();
    expect(notetaker.ids).toEqual(["notetaker:bot_ret1"]);
  });

  it("a shadow session out of attempts fails without asking the leader to re-share anything", async () => {
    await shadow("notetaker:bot_ret2", {
      state: "held",
      retry_count: RETRIEVAL_ATTEMPT_LIMIT - 1,
    });
    const svc = new CoachRetrievalService(
      Database,
      new Recording(),
      NOTETAKER_SOURCE,
      undefined,
      true,
    );
    expect((await svc.sweep()).failed).toBe(1);
    const failed = await row("notetaker:bot_ret2");
    expect(failed.state).toBe("retrieval_failed");
    expect(failed.reshare_requested_at).toBeNull();

    // Even a request set by hand is not one an admin is offered to send.
    await conn
      .updateTable("coach_intake_sessions")
      .set({ reshare_requested_at: new Date() })
      .where("source_session_id", "=", "notetaker:bot_ret2")
      .execute();
    expect(
      (await svc.pendingReshares()).map((r) => r.sourceSessionId),
    ).not.toContain("notetaker:bot_ret2");
  });
});

describe("a notetaker recording redirected to a host we do not allow waits for the allow-list", () => {
  beforeEach(clear);
  afterEach(clear);

  it("the refusal holds it without spending an attempt, even at the limit", async () => {
    await seed("notetaker:bot_ret3", {
      source: "notetaker",
      shadow: true,
      parallel_run: true,
      state: "held",
      retry_count: RETRIEVAL_ATTEMPT_LIMIT - 1,
    });
    const archive = new FakeArchive([
      { retained: false, reason: "untrusted-video-host" },
    ]);
    const result = await new CoachRetrievalService(
      Database,
      archive as any,
      NOTETAKER_SOURCE,
      undefined,
      true,
    ).sweep();
    expect(result).toMatchObject({ attempted: 1, held: 1, failed: 0 });
    const held = await row("notetaker:bot_ret3");
    expect(held.state).toBe("held");
    expect(held.retry_count).toBe(RETRIEVAL_ATTEMPT_LIMIT - 1);
  });

  it("a live notetaker copy refused the same way still runs out, so the class meeting moves on", async () => {
    await seed("notetaker:bot_ret4", {
      source: "notetaker",
      state: "held",
      retry_count: RETRIEVAL_ATTEMPT_LIMIT - 1,
    });
    const archive = new FakeArchive([
      { retained: false, reason: "untrusted-video-host" },
    ]);
    await new CoachRetrievalService(
      Database,
      archive as any,
      NOTETAKER_SOURCE,
    ).sweep();
    expect((await row("notetaker:bot_ret4")).state).toBe("retrieval_failed");
  });

  it("a shadow copy refused for resolving to a private address still spends its attempt", async () => {
    await seed("notetaker:bot_ret5", {
      source: "notetaker",
      shadow: true,
      parallel_run: true,
      state: "held",
      retry_count: RETRIEVAL_ATTEMPT_LIMIT - 1,
    });
    const archive = new FakeArchive([
      { retained: false, reason: "non-public-video-host" },
    ]);
    await new CoachRetrievalService(
      Database,
      archive as any,
      NOTETAKER_SOURCE,
      undefined,
      true,
    ).sweep();
    expect((await row("notetaker:bot_ret5")).state).toBe("retrieval_failed");
  });

  it("sessions held this way go behind the others, so a newer session is still reached", async () => {
    for (const id of ["a", "b", "c"]) {
      await seed(`notetaker:bot_wait_${id}`, {
        source: "notetaker",
        shadow: true,
        parallel_run: true,
        observed_at: new Date("2026-12-17T10:00:00Z"),
      });
    }
    await seed("notetaker:bot_fresh", {
      source: "notetaker",
      shadow: true,
      parallel_run: true,
      observed_at: new Date("2026-12-17T11:00:00Z"),
    });
    const tried: string[] = [];
    const archive = {
      async retain(id: string): Promise<RetainResult> {
        tried.push(id);
        return { retained: false, reason: "untrusted-video-host" };
      },
    };
    const sweep = new CoachRetrievalService(
      Database,
      archive as any,
      NOTETAKER_SOURCE,
      3,
      true,
    );
    await sweep.sweep();
    await sweep.sweep();
    expect(tried.slice(3)).toContain("notetaker:bot_fresh");
  });

  it("a Fireflies recording refused the same way still spends its attempt", async () => {
    await seed("ff-host");
    const { svc } = service([
      { retained: false, reason: "untrusted-video-host" },
    ]);
    await svc.sweep();
    expect((await row("ff-host")).retry_count).toBe(1);
  });
});

describe("a sweep stops starting retrievals once its time budget is spent", () => {
  beforeEach(clear);
  afterEach(clear);

  it("the sessions it did not reach are left untouched for the next tick", async () => {
    await seed("ff-1");
    await seed("ff-2");
    await seed("ff-3");
    const archive = new FakeArchive([]);
    const svc = new CoachRetrievalService(
      Database,
      archive as any,
      "bot",
      20,
      false,
      0,
    );

    const result = await svc.sweep();

    expect(archive.calls).toBe(1);
    expect(result.attempted).toBe(1);
    const untouched = await conn
      .selectFrom("coach_intake_sessions")
      .select(["state", "retry_count"])
      .where("coach_id", "=", COACH)
      .where("retry_count", "=", 0)
      .execute();
    expect(untouched).toEqual([
      { state: "observed", retry_count: 0 },
      { state: "observed", retry_count: 0 },
    ]);
  });
});

describe("a copy superseded while its retrieval runs keeps what the reconcile wrote", () => {
  beforeEach(clear);
  afterEach(clear);

  it("its failed last attempt neither fails it nor asks anyone to re-share", async () => {
    await seed("ff-head", { state: "retained" });
    await seed("ff-1", {
      state: "held",
      retry_count: RETRIEVAL_ATTEMPT_LIMIT - 1,
    });
    const archive = {
      retain: async (): Promise<RetainResult> => {
        await conn
          .updateTable("coach_intake_sessions")
          .set({
            state: "duplicate",
            superseded_from: "held",
            duplicate_of: "ff-head",
            fallback_of: "ff-head",
          })
          .where("source_session_id", "=", "ff-1")
          .execute();
        return { retained: false, reason: "retrieval-failed" };
      },
    };

    await new CoachRetrievalService(Database, archive).sweep();

    const r = await row("ff-1");
    expect(r.state).toBe("duplicate");
    expect(r.retry_count).toBe(RETRIEVAL_ATTEMPT_LIMIT - 1);
    expect(r.reshare_requested_at).toBeNull();
  });
});
