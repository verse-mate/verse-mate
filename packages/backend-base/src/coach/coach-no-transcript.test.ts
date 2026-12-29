import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { db as Database } from "database";
import {
  down,
  up,
} from "database/migrations/20261230120000-coach-no-transcript";
import { sql } from "kysely";

import type { AiChatOptions, AiChatResponse, AiProvider } from "../shared/ai";
import { CoachArchiveService } from "./coach-archive.service";
import { COACH_PIPELINE_LIVE } from "./coach-cutover";
import { CoachMonthlyService } from "./coach-monthly.service";
import { parallelRunComparison } from "./coach-parallel-run";
import {
  CoachPipelineService,
  EARLIER_RECORDINGS_PER_RUN,
} from "./coach-pipeline.service";
import {
  bodyAnswer,
  bodySentences,
  isBodyCall,
} from "./coach-report-body.fixture";
import { CoachScoringService } from "./coach-scoring.service";
import { NO_TRANSCRIPT, noSpeech } from "./coach-session-state";
import { CoachService } from "./coach.service";
import type {
  FirefliesDetailClient,
  FirefliesTranscript,
  FirefliesTranscriptDetail,
} from "./fireflies.client";
import { DIMENSIONS } from "./rubric";

/**
 * A session nobody spoke in never becomes a coaching report.
 *
 * The notetaker joins every scheduled class meeting, so when a class does not
 * meet it records the empty Zoom room. The pipeline scored those recordings
 * and published 0/100 reports ("not assessable from the supplied recording")
 * that showed among the leader's classes and pulled their latest score, trend
 * and monthly figures down. Now such a session ends in `no_transcript`, and a
 * report an earlier pipeline made from one is in no list or aggregate.
 */

const conn = Database.getOrCreateConnection();
const COACH = "nt-coach";
const EMAIL = "nt-leader@example.test";

beforeAll(() => {
  process.env[COACH_PIPELINE_LIVE] = "true";
});
afterAll(() => {
  delete process.env[COACH_PIPELINE_LIVE];
});

class CountingAi implements AiProvider {
  readonly name = "fake";
  calls = 0;
  async chatComplete(opts: AiChatOptions): Promise<AiChatResponse> {
    this.calls += 1;
    if (isBodyCall(opts)) return { content: bodyAnswer(), model: "fake" };
    if (opts.messages.some((m) => m.images?.length))
      return {
        content: JSON.stringify({ score: 4, rationale: "a map on screen" }),
        model: "fake",
      };
    return {
      content: JSON.stringify({
        dimensions: DIMENSIONS.filter((d) => d.n !== 7).map((d) => ({
          n: d.n,
          score: 4,
          rationale: `a genuine reason for dimension ${d.n} at 12:${String(d.n).padStart(2, "0")}`,
        })),
      }),
      model: "fake",
    };
  }
  private no(name: string): never {
    throw new Error(`CountingAi.${name} is not part of the pipeline`);
  }
  responsesCreate = () => this.no("responsesCreate");
  filesCreate = () => this.no("filesCreate");
  filesRetrieve = () => this.no("filesRetrieve");
  filesContent = () => this.no("filesContent");
  batchesCreate = () => this.no("batchesCreate");
  batchesRetrieve = () => this.no("batchesRetrieve");
  batchesCancel = () => this.no("batchesCancel");
}

/** The provider's copy of one recording: spoken, or the empty room. */
class Recording implements FirefliesDetailClient {
  constructor(
    private readonly sentences: FirefliesTranscriptDetail["sentences"],
  ) {}
  async listTranscripts(): Promise<FirefliesTranscript[]> {
    return [];
  }
  async getTranscript(): Promise<FirefliesTranscriptDetail | null> {
    return {
      id: "ff-nt-1",
      title: "Thursday nights",
      host_email: null,
      organizer_email: null,
      dateString: "2026-12-24T01:00:00.000Z",
      duration: 24,
      audio_url: null,
      video_url: "https://cdn.fireflies.ai/rec/empty.mp4",
      transcript_url: null,
      sentences: this.sentences,
    };
  }
}

const EMPTY_ROOM = new Recording([]);
const A_CLASS = new Recording(bodySentences());

/** Stored transcripts, by session id, as the archive writes them. */
function storage(
  transcripts: Record<string, unknown[] | "unreadable" | "throws">,
) {
  return {
    async getGlobalObjectText(key: string): Promise<string | null> {
      const id = Object.keys(transcripts).find(
        (s) => CoachArchiveService.transcriptKey(s) === key,
      );
      const stored = id === undefined ? undefined : transcripts[id];
      if (stored === undefined) return null;
      if (stored === "throws") throw new Error("the bucket did not answer");
      if (stored === "unreadable") return "{not json";
      return JSON.stringify({ sourceSessionId: id, sentences: stored });
    },
  };
}

function pipeline(
  client: FirefliesDetailClient,
  ai = new CountingAi(),
  stored: ReturnType<typeof storage> = storage({}),
) {
  return new CoachPipelineService(Database, client, null, {
    scoring: new CoachScoringService(Database, ai),
    frames: { extract: async () => [] } as never,
    storage: stored,
  });
}

async function session(id: string, over: Record<string, unknown> = {}) {
  await conn
    .insertInto("coach_intake_sessions")
    .values({
      source_session_id: id,
      coach_id: COACH,
      matched_by: "title_match",
      title: "Thursday nights",
      session_date: "2026-12-24",
      state: "retained",
      ...over,
    })
    .execute();
}

/** A report an earlier pipeline published for session `id`. */
async function report(
  id: string,
  date: string,
  score: number,
  over: { held?: boolean; state?: string; parallel?: boolean } = {},
) {
  const reportId = `nt-report-${id}`;
  await conn
    .insertInto("coach_reports")
    .values({
      id: reportId,
      coach_id: COACH,
      session_date: date,
      source_session_id: id,
      legacy_ids: [],
      summary: JSON.stringify({
        dateLabel: date,
        session: id,
        score,
        status: "Early Stage",
      }),
      metrics: JSON.stringify({
        clusters: [],
        dimensions: [
          {
            n: 1,
            name: "Session Structure & Flow",
            score: score > 0 ? 4 : null,
          },
        ],
      }),
      body: {},
      held: over.held ?? false,
    })
    .execute();
  await session(id, {
    session_date: date,
    state: over.state ?? "delivered",
    report_id: reportId,
    parallel_run: over.parallel ?? false,
  });
  return reportId;
}

const row = (id: string) =>
  conn
    .selectFrom("coach_intake_sessions")
    .selectAll()
    .where("source_session_id", "=", id)
    .executeTakeFirstOrThrow();

async function clear() {
  await conn
    .deleteFrom("coach_intake_sessions")
    .where("source_session_id", "like", "ff-nt-%")
    .execute();
  await conn
    .deleteFrom("coach_reports")
    .where("coach_id", "=", COACH)
    .execute();
  await conn.deleteFrom("coach_leaders").where("email", "=", EMAIL).execute();
  await conn
    .deleteFrom("coach_rotating_classes")
    .where("name", "=", "nt-rotating")
    .execute();
}

beforeEach(async () => {
  await clear();
  await conn
    .insertInto("coach_leaders")
    .values({ slug: COACH, email: EMAIL, name: "Bryan Leader" })
    .execute();
});
afterEach(clear);

describe("what counts as nobody speaking", () => {
  it("a transcript with no line, or only blank ones, has no speech; one word is speech", () => {
    expect(noSpeech([])).toBe(true);
    expect(noSpeech([{ text: "" }, { text: "   " }])).toBe(true);
    expect(noSpeech([{ text: "" }, { text: "Amen" }])).toBe(false);
  });
});

describe("the pipeline settles a recording nobody spoke in instead of scoring it", () => {
  it("the empty room ends in no_transcript: no report, no model call, no failure counted", async () => {
    await session("ff-nt-1");
    const ai = new CountingAi();
    const [result] = await pipeline(EMPTY_ROOM, ai).run();
    expect(result).toMatchObject({
      sourceSessionId: "ff-nt-1",
      outcome: "no-transcript",
    });
    expect(result.reportId).toBeUndefined();
    expect(ai.calls).toBe(0);
    const settled = await row("ff-nt-1");
    expect(settled.state).toBe(NO_TRANSCRIPT);
    expect(settled.no_transcript_from).toBe("retained");
    expect(settled.transcript_checked_at).not.toBeNull();
    expect(settled.retry_count).toBe(0);
    expect(settled.report_id).toBeNull();
    expect(
      await conn
        .selectFrom("coach_reports")
        .select("id")
        .where("source_session_id", "=", "ff-nt-1")
        .execute(),
    ).toEqual([]);
  });

  it("is settled for good: the next run neither scores it nor reads it again", async () => {
    await session("ff-nt-1");
    await pipeline(EMPTY_ROOM).run();
    const ai = new CountingAi();
    expect(await pipeline(A_CLASS, ai).run()).toEqual([]);
    expect(ai.calls).toBe(0);
    expect((await row("ff-nt-1")).state).toBe(NO_TRANSCRIPT);
  });

  it("lets go of a scoring batch the session was waiting in", async () => {
    await session("ff-nt-1", {
      scoring_batch_id: "batch-nt",
      scoring_batch_sent_at: new Date(),
    });
    const svc = pipeline(EMPTY_ROOM);
    // The batch came back: the run reads the recording before it publishes
    (svc as unknown as { scoring: CoachScoringService }).scoring.batchScoring =
      async () =>
        ({
          state: "done",
          score: async () => ({ ok: false, failure: "unused" }),
        }) as never;
    const [result] = await svc.run();
    expect(result.outcome).toBe("no-transcript");
    expect(await row("ff-nt-1")).toMatchObject({
      state: NO_TRANSCRIPT,
      scoring_batch_id: null,
      scoring_batch_sent_at: null,
    });
  });

  it("a rotating class's empty room is settled before anyone is asked which leader led it", async () => {
    const { id } = await conn
      .insertInto("coach_rotating_classes")
      .values({ name: "nt-rotating", group_email: "nt-group@example.test" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await session("ff-nt-1", {
      coach_id: null,
      matched_by: "rotating_class",
      rotating_class_id: id,
    });
    const ai = new CountingAi();
    const [result] = await pipeline(EMPTY_ROOM, ai).run();
    expect(result.outcome).toBe("no-transcript");
    expect(ai.calls).toBe(0);
    expect(await row("ff-nt-1")).toMatchObject({
      state: NO_TRANSCRIPT,
      coach_id: null,
      leader_cue: null,
    });
  });

  it("a class someone spoke in is scored as before, and the run notes that its transcript was read", async () => {
    await session("ff-nt-1");
    const [result] = await pipeline(A_CLASS).run();
    expect(result.outcome).toBe("scored-awaiting-review");
    expect(result.reportId).toBeString();
    const scored = await row("ff-nt-1");
    expect(scored.state).not.toBe(NO_TRANSCRIPT);
    expect(scored.transcript_checked_at).not.toBeNull();
    expect(scored.no_transcript_from).toBeNull();
  });
});

describe("the sessions reported on before the check are read once and settled the same way", () => {
  it("a stored transcript nobody spoke in moves its session to no_transcript and keeps the state it had", async () => {
    await report("ff-nt-empty", "2026-12-24", 0, {
      held: true,
      state: "scored",
      parallel: true,
    });
    await report("ff-nt-spoken", "2026-12-19", 86.6);
    await report("ff-nt-gone", "2026-12-12", 77);
    const results = await pipeline(
      A_CLASS,
      new CountingAi(),
      storage({ "ff-nt-empty": [], "ff-nt-spoken": bodySentences() }),
    ).run();
    expect(results).toEqual([
      expect.objectContaining({
        sourceSessionId: "ff-nt-empty",
        outcome: "no-transcript",
      }),
    ]);
    expect(await row("ff-nt-empty")).toMatchObject({
      state: NO_TRANSCRIPT,
      no_transcript_from: "scored",
      report_id: "nt-report-ff-nt-empty",
    });
    // Spoken, or nothing stored to read: as it was, and not read again
    for (const id of ["ff-nt-spoken", "ff-nt-gone"]) {
      const kept = await row(id);
      expect(kept.state).toBe("delivered");
      expect(kept.transcript_checked_at).not.toBeNull();
    }
    expect(
      await pipeline(
        A_CLASS,
        new CountingAi(),
        storage({ "ff-nt-spoken": [] }),
      ).run(),
    ).toEqual([]);
    expect((await row("ff-nt-spoken")).state).toBe("delivered");
  });

  it("a transcript of only blank lines is nobody speaking; one the bucket could not serve is tried again next run", async () => {
    await report("ff-nt-blank", "2026-12-24", 0);
    await report("ff-nt-down", "2026-12-26", 6.6);
    await pipeline(
      A_CLASS,
      new CountingAi(),
      storage({
        "ff-nt-blank": [{ text: "  " }, { text: "" }],
        "ff-nt-down": "throws",
      }),
    ).run();
    expect((await row("ff-nt-blank")).state).toBe(NO_TRANSCRIPT);
    expect(await row("ff-nt-down")).toMatchObject({
      state: "delivered",
      transcript_checked_at: null,
    });
    await pipeline(
      A_CLASS,
      new CountingAi(),
      storage({ "ff-nt-down": [] }),
    ).run();
    expect(await row("ff-nt-down")).toMatchObject({
      state: NO_TRANSCRIPT,
      no_transcript_from: "delivered",
    });
  });

  it("an unreadable transcript leaves the session as it is; a send in flight finishes first", async () => {
    await report("ff-nt-garbled", "2026-12-24", 0);
    await report("ff-nt-sending", "2026-12-26", 0, { state: "delivering" });
    await pipeline(
      A_CLASS,
      new CountingAi(),
      storage({ "ff-nt-garbled": "unreadable", "ff-nt-sending": [] }),
    ).run();
    expect((await row("ff-nt-garbled")).state).toBe("delivered");
    expect(await row("ff-nt-sending")).toMatchObject({
      state: "delivering",
      transcript_checked_at: null,
    });
  });

  it("reads a bounded number per run, newest first", async () => {
    for (let i = 0; i < EARLIER_RECORDINGS_PER_RUN + 2; i++)
      await report(
        `ff-nt-many-${String(i).padStart(2, "0")}`,
        `2026-11-${String(i + 1).padStart(2, "0")}`,
        70,
      );
    await pipeline(A_CLASS).run();
    const unread = await conn
      .selectFrom("coach_intake_sessions")
      .select("source_session_id")
      .where("source_session_id", "like", "ff-nt-many-%")
      .where("transcript_checked_at", "is", null)
      .orderBy("source_session_id")
      .execute();
    expect(unread.map((r) => r.source_session_id)).toEqual([
      "ff-nt-many-00",
      "ff-nt-many-01",
    ]);
  });
});

describe("a report of a session nobody spoke in is in no list or aggregate", () => {
  beforeEach(async () => {
    await report("ff-nt-dec19", "2026-12-19", 86.6);
    await report("ff-nt-dec24", "2026-12-24", 0, {
      held: true,
      state: NO_TRANSCRIPT,
    });
    await report("ff-nt-dec26", "2026-12-26", 0, { state: NO_TRANSCRIPT });
  });

  it("the leader's and the admin's session lists, their totals and the streak leave it out", async () => {
    const service = new CoachService(Database);
    for (const audience of ["leader", "admin"] as const) {
      const page = await service.getReportSummaries(COACH, {}, audience);
      expect(page.items.map((r) => r.id)).toEqual(["nt-report-ff-nt-dec19"]);
      expect(page.total).toBe(1);
      expect(page.quarterSessions).toBe(1);
    }
  });

  it("the roster's count and latest score are the class's, not the empty room's", async () => {
    const roster = await new CoachService(Database).listCoaches();
    const leader = roster.find((c) => c.id === COACH);
    expect(leader?.sessionCount).toBe(1);
    expect(leader?.latest?.date).toBe("2026-12-19");
    expect(leader?.latest?.score).toBe(86.6);
  });

  it("the trend series and its change leave it out", async () => {
    const trends = await new CoachService(Database).getTrendsById(COACH);
    expect(trends?.scoreSeries.map((p) => p.date)).toEqual(["2026-12-19"]);
    expect(trends?.delta).toBeNull();
  });

  it("the monthly summary reads only the class", async () => {
    const monthly = new CoachMonthlyService(Database, new CountingAi(), null);
    const read = await (
      monthly as unknown as {
        visibleReports: (
          c: string,
          m: string,
        ) => Promise<Array<{ id: string }>>;
      }
    ).visibleReports(COACH, "2026-12");
    expect(read.map((r) => r.id)).toEqual(["nt-report-ff-nt-dec19"]);
  });

  it("an admin can still open it by id", async () => {
    const opened = await new CoachService(Database).getReportDetail(
      COACH,
      "nt-report-ff-nt-dec26",
      "admin",
    );
    expect(opened?.id).toBe("nt-report-ff-nt-dec26");
  });

  it("it is not a pipeline failure to act on", async () => {
    const { sessions } = await new CoachService(Database).listPipelineFailures({
      limit: 100,
    });
    expect(
      sessions
        .map((s) => s.sourceSessionId)
        .filter((id) => id.startsWith("ff-nt-")),
    ).toEqual([]);
  });

  it("the parallel-run comparison has nothing of it to compare", async () => {
    await conn
      .updateTable("coach_intake_sessions")
      .set({ parallel_run: true })
      .where("source_session_id", "in", ["ff-nt-dec19", "ff-nt-dec24"])
      .execute();
    const comparison = JSON.stringify(await parallelRunComparison(Database));
    expect(comparison).toContain("nt-report-ff-nt-dec19");
    expect(comparison).not.toContain("nt-report-ff-nt-dec24");
  });
});

describe("the migration can be taken back", () => {
  it("the down puts each settled session back in the state it had; the up allows the state again", async () => {
    await report("ff-nt-was-scored", "2026-12-24", 0, {
      held: true,
      state: "scored",
    });
    await session("ff-nt-was-retained", { session_date: "2026-12-31" });
    await conn
      .updateTable("coach_intake_sessions")
      .set({ state: NO_TRANSCRIPT, no_transcript_from: sql`state` })
      .where("source_session_id", "in", [
        "ff-nt-was-scored",
        "ff-nt-was-retained",
      ])
      .execute();
    class RolledBack extends Error {}
    await conn
      .transaction()
      .execute(async (trx) => {
        await down(trx as never);
        const { rows } = await sql<{ id: string; state: string }>`
          SELECT source_session_id AS id, state FROM coach_intake_sessions
          WHERE source_session_id LIKE 'ff-nt-was-%' ORDER BY 1`.execute(trx);
        expect(rows).toEqual([
          { id: "ff-nt-was-retained", state: "retained" },
          { id: "ff-nt-was-scored", state: "scored" },
        ]);
        await up(trx as never);
        await sql`UPDATE coach_intake_sessions SET state = ${NO_TRANSCRIPT} WHERE source_session_id = 'ff-nt-was-scored'`.execute(
          trx,
        );
        throw new RolledBack();
      })
      .catch((error) => {
        if (!(error instanceof RolledBack)) throw error;
      });
    expect((await row("ff-nt-was-scored")).state).toBe(NO_TRANSCRIPT);
  });
});
