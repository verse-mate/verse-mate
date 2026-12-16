import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { db as Database } from "database";

import { reattributeSession, reattributeUnresolved } from "./coach-attribution";
import { COACH_PIPELINE_LIVE } from "./coach-cutover";
import {
  type ParallelRunComparison,
  compareScores,
  endParallelRun,
  parallelRunComparison,
} from "./coach-parallel-run";
import { legacySourceSessionId } from "./coach-store.transform";
import { composeBaseScore, composeComposite } from "./rubric";

const conn = Database.getOrCreateConnection();
const A = "parallel-leader-a";
const B = "parallel-leader-b";
const LEADERS = [A, B];

async function clear() {
  await conn
    .deleteFrom("coach_intake_sessions")
    .where("source_session_id", "like", "ff-parallel-%")
    .execute();
  await conn
    .deleteFrom("coach_intake_sessions")
    .where("source_session_id", "like", "notetaker:bot_parallel%")
    .execute();
  await conn
    .deleteFrom("coach_reports")
    .where("coach_id", "in", LEADERS)
    .execute();
  await conn.deleteFrom("coach_leaders").where("slug", "in", LEADERS).execute();
}

const twelve = (first: Array<number | null>, rest: number | null = 4) =>
  Array.from({ length: 12 }, (_, i) => (i < first.length ? first[i] : rest));

async function host(
  coachId: string,
  date: string,
  composite: number | null,
  dims: Array<number | null>,
  ordinal = 0,
) {
  const id = `host-${coachId}-${date}-${ordinal}`;
  await conn
    .insertInto("coach_reports")
    .values({
      id,
      coach_id: coachId,
      session_date: date,
      source_session_id: legacySourceSessionId(coachId, date, ordinal),
      legacy_ids: [],
      summary: composite === null ? {} : { score: composite },
      metrics: JSON.stringify({
        dimensions: dims.map((score, i) => ({ n: i + 1, score, note: "r" })),
      }),
      body: {},
    })
    .execute();
  return id;
}

async function backend(
  sourceSessionId: string,
  coachId: string,
  date: string,
  machine: Array<number | null>,
  corrected: Array<number | null> = machine,
  newcomerBonus = 1,
) {
  const reportId = `backend-${sourceSessionId}`;
  await conn
    .insertInto("coach_reports")
    .values({
      id: reportId,
      coach_id: coachId,
      session_date: date,
      source_session_id: sourceSessionId,
      legacy_ids: [],
      summary: {},
      metrics: JSON.stringify({ newcomerBonus, sizeBonus: 0.5 }),
      body: {},
      held: true,
    })
    .execute();
  await conn
    .insertInto("coach_report_dimension_scores")
    .values(
      machine.map((score, i) => ({
        report_id: reportId,
        dimension_n: i + 1,
        score: corrected[i],
        machine_score: score,
        rationale: "r",
        provenance: corrected[i] === score ? "machine" : "human",
      })),
    )
    .execute();
  await conn
    .insertInto("coach_intake_sessions")
    .values({
      source_session_id: sourceSessionId,
      coach_id: coachId,
      matched_by: "title_match",
      title: "t",
      session_date: date,
      state: "scored",
      report_id: reportId,
      parallel_run: true,
    })
    .execute();
  return reportId;
}

function machineComposite(scores: Array<number | null>) {
  const { base } = composeBaseScore(new Map(scores.map((s, i) => [i + 1, s])));
  return composeComposite(base, { newcomerBonus: 1, sizeBonus: 0.5 });
}

async function read(): Promise<ParallelRunComparison> {
  const all = await parallelRunComparison(Database);
  const ours = (c: string | null) => c !== null && LEADERS.includes(c);
  return {
    ...all,
    sessions: all.sessions.filter((s) => ours(s.coachId)),
    needsPairing: all.needsPairing.filter((s) => ours(s.coachId)),
    unmatched: {
      backend: all.unmatched.backend.filter((s) => ours(s.coachId)),
      host: all.unmatched.host.filter((s) => ours(s.coachId)),
    },
  };
}

describe("Machine Scores Are Compared With The Host's During The Parallel Run", () => {
  beforeEach(async () => {
    await clear();
    await conn
      .insertInto("coach_leaders")
      .values(
        LEADERS.map((slug) => ({
          slug,
          email: `${slug}@example.test`,
          name: slug,
        })),
      )
      .execute();
  });
  afterEach(clear);

  it("A session both systems scored: host 78.0 with 4, 3, 5 against backend 74.5 with 4, 4, not-applicable differs by 3.5, 2 of 2 within one, flagged only for the one-sided not-applicable", () => {
    const compared = compareScores(
      { composite: 78.0, dimensions: [4, 3, 5] },
      { composite: 74.5, dimensions: [4, 4, null] },
    );
    expect(compared.compositeDifference).toBe(3.5);
    expect(compared.dimensions).toEqual([
      { n: 1, host: 4, backend: 4, difference: 0 },
      { n: 2, host: 3, backend: 4, difference: 1 },
      { n: 3, host: 5, backend: null, difference: null },
    ]);
    expect(compared.withinOne).toBe(2);
    expect(compared.comparable).toBe(2);
    expect(compared.flagged).toBe(true);
    expect(compared.flagReasons).toEqual(["one-sided-not-applicable"]);
  });

  it("A session both systems scored, read from the store: host 78.0 with 4, 3, 5 against backend 74.5 with 4, 4, not-applicable differs by 3.5, 2 of 2 within one, flagged only for the one-sided not-applicable", async () => {
    const machine = twelve([4, 4, null]);
    const { base } = composeBaseScore(
      new Map(machine.map((score, i) => [i + 1, score])),
    );
    await backend(
      "ff-parallel-1",
      A,
      "2026-10-01",
      machine,
      machine,
      74.5 - base - 0.5,
    );
    await host(A, "2026-10-01", 78.0, twelve([4, 3, 5], null));
    const { sessions } = await read();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      backend: { composite: 74.5 },
      host: { composite: 78 },
      compositeDifference: 3.5,
      withinOne: 2,
      comparable: 2,
      flagged: true,
      flagReasons: ["one-sided-not-applicable"],
    });
    expect(sessions[0].dimensions.slice(0, 3)).toEqual([
      { n: 1, host: 4, backend: 4, difference: 0 },
      { n: 2, host: 3, backend: 4, difference: 1 },
      { n: 3, host: 5, backend: null, difference: null },
    ]);
  });

  it("a dimension not-applicable on the host's side is shown, left out of the share and flagged as its own reason, and half points from the host compare as they are: 1.5 apart is neither within one nor flagged", () => {
    const compared = compareScores(
      { composite: 80, dimensions: [null, 3.5, 4.5] },
      { composite: 80, dimensions: [4, 5, 4] },
    );
    expect(compared.dimensions).toEqual([
      { n: 1, host: null, backend: 4, difference: null },
      { n: 2, host: 3.5, backend: 5, difference: 1.5 },
      { n: 3, host: 4.5, backend: 4, difference: 0.5 },
    ]);
    expect(compared.comparable).toBe(2);
    expect(compared.withinOne).toBe(1);
    expect(compared.flagReasons).toEqual(["one-sided-not-applicable"]);
    expect(
      compareScores(
        { composite: 80, dimensions: [null, 3.5, 4.5] },
        { composite: 80, dimensions: [null, 5, 4] },
      ).flagged,
    ).toBe(false);
  });

  it("matches the backend's session to the host's report on leader and date, using the machine scores before any admin correction", async () => {
    const machine = twelve([4, 4, null]);
    await backend(
      "ff-parallel-1",
      A,
      "2026-10-01",
      machine,
      twelve([2, 4, null]),
    );
    const hostId = await host(A, "2026-10-01", 78.0, twelve([4, 3, 5]));

    const { sessions, unmatched } = await read();
    expect(unmatched).toEqual({ backend: [], host: [] });
    expect(sessions).toHaveLength(1);
    const [s] = sessions;
    expect(s).toMatchObject({
      coachId: A,
      date: "2026-10-01",
      backend: {
        sourceSessionId: "ff-parallel-1",
        reportId: "backend-ff-parallel-1",
      },
      host: { reportId: hostId, composite: 78.0 },
    });
    expect(s.backend.composite).toBeCloseTo(machineComposite(machine), 6);
    expect(s.dimensions[0]).toEqual({
      n: 1,
      host: 4,
      backend: 4,
      difference: 0,
    });
    expect(s.dimensions[2]).toEqual({
      n: 3,
      host: 5,
      backend: null,
      difference: null,
    });
    expect(s.comparable).toBe(11);
  });

  it("A large difference is flagged: a composite more than 5 apart, or one dimension 2 apart", () => {
    expect(
      compareScores(
        { composite: 80, dimensions: [4] },
        { composite: 74.9, dimensions: [4] },
      ).flagged,
    ).toBe(true);
    expect(
      compareScores(
        { composite: 80, dimensions: [4] },
        { composite: 75, dimensions: [4] },
      ).flagged,
    ).toBe(false);
    expect(
      compareScores(
        { composite: 80, dimensions: [4, 5] },
        { composite: 80, dimensions: [4, 3] },
      ).flagged,
    ).toBe(true);
  });

  it("a host report with no composite is not compared on the composite: no difference, never flagged for it, its dimensions still compared", async () => {
    await backend("ff-parallel-1", A, "2026-10-01", twelve([4, 4]));
    await host(A, "2026-10-01", null, twelve([4, 3]));
    const [s] = (await read()).sessions;
    expect(s.host.composite).toBeNull();
    expect(s.compositeDifference).toBeNull();
    expect(s.flagged).toBe(false);
    expect(s.comparable).toBe(12);
    expect(s.withinOne).toBe(12);

    await backend("ff-parallel-2", B, "2026-10-01", twelve([4, 2]));
    await host(B, "2026-10-01", null, twelve([4, 4]));
    expect((await read()).sessions.find((c) => c.coachId === B)?.flagged).toBe(
      true,
    );
  });

  it("the host's report for the first parallel-run day is listed even while the backend's session of that day is not scored yet", async () => {
    await conn
      .insertInto("coach_intake_sessions")
      .values({
        source_session_id: "ff-parallel-first-day",
        coach_id: B,
        matched_by: "title_match",
        title: "t",
        session_date: "2026-09-30",
        state: "observed",
        parallel_run: true,
      })
      .execute();
    await backend("ff-parallel-1", A, "2026-10-01", twelve([]));
    const firstDay = await host(B, "2026-09-30", 70, twelve([]));
    expect((await read()).unmatched.host).toEqual([
      { coachId: B, date: "2026-09-30", reportId: firstDay },
    ]);
  });

  it("The host's report arrives after the backend scored: the session moves from unmatched to compared", async () => {
    await backend("ff-parallel-1", A, "2026-10-01", twelve([]));
    expect((await read()).unmatched.backend).toEqual([
      {
        coachId: A,
        date: "2026-10-01",
        sourceSessionId: "ff-parallel-1",
        reportId: "backend-ff-parallel-1",
      },
    ]);
    await host(A, "2026-10-01", 70, twelve([]));
    const after = await read();
    expect(after.unmatched.backend).toEqual([]);
    expect(after.sessions).toHaveLength(1);
  });

  it("The host's report is rewritten upstream: the comparison uses the rewritten values", async () => {
    await backend("ff-parallel-1", A, "2026-10-01", twelve([]));
    const hostId = await host(A, "2026-10-01", 70, twelve([4]));
    await conn
      .updateTable("coach_reports")
      .set({
        summary: JSON.stringify({ score: 90 }),
        metrics: JSON.stringify({
          dimensions: twelve([1]).map((score, i) => ({ n: i + 1, score })),
        }),
      })
      .where("id", "=", hostId)
      .execute();
    const [s] = (await read()).sessions;
    expect(s.host.composite).toBe(90);
    expect(s.dimensions[0]).toEqual({
      n: 1,
      host: 1,
      backend: 4,
      difference: 3,
    });
    expect(s.flagged).toBe(true);
  });

  it("The backend's session is re-attributed: it is compared against the new leader's host report for the date", async () => {
    await backend("ff-parallel-1", A, "2026-10-01", twelve([]));
    await host(B, "2026-10-01", 70, twelve([]));
    expect((await read()).sessions).toEqual([]);

    expect(
      await reattributeSession(Database, "ff-parallel-1", B, A),
    ).toMatchObject({ ok: true });
    const after = await read();
    expect(after.sessions.map((s) => s.coachId)).toEqual([B]);
    expect(after.unmatched).toEqual({ backend: [], host: [] });
  });

  it("Two sessions for one leader on one date: listed for an admin to pair, none compared by guess", async () => {
    await backend("ff-parallel-1", A, "2026-10-01", twelve([]));
    await backend("ff-parallel-2", A, "2026-10-01", twelve([3]));
    const hostId = await host(A, "2026-10-01", 70, twelve([]));
    await host(B, "2026-10-02", 70, twelve([]));
    const hostB0 = `host-${B}-2026-10-02-0`;
    const hostB1 = await host(B, "2026-10-02", 71, twelve([]), 1);
    await backend("ff-parallel-3", B, "2026-10-02", twelve([]));

    const { sessions, needsPairing, counts } = await read();
    expect(sessions).toEqual([]);
    expect(needsPairing).toEqual([
      {
        coachId: A,
        date: "2026-10-01",
        backend: [
          {
            sourceSessionId: "ff-parallel-1",
            reportId: "backend-ff-parallel-1",
          },
          {
            sourceSessionId: "ff-parallel-2",
            reportId: "backend-ff-parallel-2",
          },
        ],
        host: [{ reportId: hostId }],
      },
      {
        coachId: B,
        date: "2026-10-02",
        backend: [
          {
            sourceSessionId: "ff-parallel-3",
            reportId: "backend-ff-parallel-3",
          },
        ],
        host: [{ reportId: hostB0 }, { reportId: hostB1 }],
      },
    ]);
    expect(counts.needsPairing).toBeGreaterThanOrEqual(2);
  });

  it("A session only one system scored, including one the two systems attributed to different leaders: each side is listed unmatched", async () => {
    await backend("ff-parallel-1", A, "2026-10-01", twelve([]));
    const hostId = await host(B, "2026-10-01", 70, twelve([]));
    const { sessions, unmatched } = await read();
    expect(sessions).toEqual([]);
    expect(unmatched.backend.map((s) => s.sourceSessionId)).toEqual([
      "ff-parallel-1",
    ]);
    expect(unmatched.host).toEqual([
      { coachId: B, date: "2026-10-01", reportId: hostId },
    ]);
  });

  it("the overall share and counts add up across compared sessions", async () => {
    await backend("ff-parallel-1", A, "2026-10-01", twelve([]));
    await host(A, "2026-10-01", machineComposite(twelve([])), twelve([]));
    await backend("ff-parallel-2", B, "2026-10-01", twelve([5, 5]));
    await host(B, "2026-10-01", 70, twelve([2, 4]));
    const all = await parallelRunComparison(Database);
    const ours = all.sessions.filter((s) => LEADERS.includes(s.coachId));
    expect(ours.map((s) => s.withinOne)).toEqual([12, 11]);
    expect(ours.map((s) => s.flagged)).toEqual([false, true]);
    expect(all.share.withinOne).toBe(
      all.sessions.reduce((n, s) => n + s.withinOne, 0),
    );
    expect(all.share.comparable).toBe(
      all.sessions.reduce((n, s) => n + s.comparable, 0),
    );
    expect(all.counts.compared).toBe(all.sessions.length);
    expect(all.counts.flagged).toBe(
      all.sessions.filter((s) => s.flagged).length,
    );
  });

  it("a notetaker shadow session is not the backend's side of this comparison: it has its own", async () => {
    await backend("ff-parallel-1", A, "2026-10-01", twelve([4]));
    await backend("notetaker:bot_parallel1", A, "2026-10-01", twelve([2]));
    await conn
      .updateTable("coach_intake_sessions")
      .set({ source: "notetaker", shadow: true })
      .where("source_session_id", "=", "notetaker:bot_parallel1")
      .execute();
    await host(A, "2026-10-01", 78, twelve([4]));
    const { sessions, needsPairing, unmatched } = await read();
    expect(needsPairing).toEqual([]);
    expect(unmatched.backend).toEqual([]);
    expect(sessions.map((s) => s.backend.sourceSessionId)).toEqual([
      "ff-parallel-1",
    ]);
  });

  it("a live notetaker copy of record is the backend's side, and the copy waiting behind it is not a second one", async () => {
    await backend("notetaker:bot_parallel1", A, "2026-10-01", twelve([4]));
    await backend("ff-parallel-1", A, "2026-10-01", twelve([2]));
    await conn
      .updateTable("coach_intake_sessions")
      .set({ source: "notetaker" })
      .where("source_session_id", "=", "notetaker:bot_parallel1")
      .execute();
    await conn
      .updateTable("coach_intake_sessions")
      .set({ fallback_of: "notetaker:bot_parallel1" })
      .where("source_session_id", "=", "ff-parallel-1")
      .execute();
    await host(A, "2026-10-01", 78, twelve([4]));
    const { sessions, needsPairing, unmatched } = await read();
    expect(needsPairing).toEqual([]);
    expect(unmatched.backend).toEqual([]);
    expect(sessions.map((s) => s.backend.sourceSessionId)).toEqual([
      "notetaker:bot_parallel1",
    ]);
  });

  it("a session the backend scored while live is not part of the comparison", async () => {
    await backend("ff-parallel-1", A, "2026-10-01", twelve([]));
    await conn
      .updateTable("coach_intake_sessions")
      .set({ parallel_run: false })
      .where("source_session_id", "=", "ff-parallel-1")
      .execute();
    await host(A, "2026-10-02", 70, twelve([]));
    const { sessions, unmatched } = await read();
    expect(sessions).toEqual([]);
    expect(unmatched.backend).toEqual([]);
  });
});

describe("ending the parallel run at cutover", () => {
  beforeEach(clear);
  afterEach(clear);

  it("a session the host never reported leaves the parallel run, and one the host reported stays in it", async () => {
    await backend("ff-parallel-reported", A, "2026-10-01", twelve([4]));
    await host(A, "2026-10-01", 78, twelve([4]));
    await backend("ff-parallel-unreported", A, "2026-10-08", twelve([4]));
    await conn
      .insertInto("coach_intake_sessions")
      .values({
        source_session_id: "ff-parallel-unattributed",
        coach_id: null,
        matched_by: "unresolved",
        title: "t",
        session_date: "2026-10-08",
        state: "observed",
        parallel_run: true,
      })
      .execute();

    expect(await endParallelRun(Database)).toBe(1);
    const rows = await conn
      .selectFrom("coach_intake_sessions")
      .select(["source_session_id", "parallel_run"])
      .where("source_session_id", "like", "ff-parallel-%")
      .orderBy("source_session_id")
      .execute();
    expect(rows).toEqual([
      { source_session_id: "ff-parallel-reported", parallel_run: true },
      { source_session_id: "ff-parallel-unattributed", parallel_run: true },
      { source_session_id: "ff-parallel-unreported", parallel_run: false },
    ]);
  });

  it("a copy waiting behind another copy of its class meeting leaves the parallel run with it", async () => {
    await backend("ff-parallel-head", A, "2026-10-08", twelve([4]));
    await backend("ff-parallel-waits", A, "2026-10-08", twelve([4]));
    await conn
      .updateTable("coach_intake_sessions")
      .set({ fallback_of: "ff-parallel-head" })
      .where("source_session_id", "=", "ff-parallel-waits")
      .execute();

    expect(await endParallelRun(Database)).toBe(2);
    expect(
      (
        await conn
          .selectFrom("coach_intake_sessions")
          .select("parallel_run")
          .where("source_session_id", "=", "ff-parallel-waits")
          .executeTakeFirstOrThrow()
      ).parallel_run,
    ).toBe(false);
  });

  it("a notetaker shadow session stays in the parallel run at cutover, whether or not the host reported its class", async () => {
    for (const [id, date] of [
      ["notetaker:bot_parallelA", "2026-10-08"],
      ["notetaker:bot_parallelB", "2026-10-01"],
    ]) {
      await backend(id, A, date, twelve([4]));
      await conn
        .updateTable("coach_intake_sessions")
        .set({ source: "notetaker", shadow: true })
        .where("source_session_id", "=", id)
        .execute();
    }
    await host(A, "2026-10-01", 78, twelve([4]));

    expect(await endParallelRun(Database)).toBe(0);
    expect(
      await endParallelRun(Database, [
        "notetaker:bot_parallelA",
        "notetaker:bot_parallelB",
      ]),
    ).toBe(0);
    const rows = await conn
      .selectFrom("coach_intake_sessions")
      .select("parallel_run")
      .where("source_session_id", "like", "notetaker:bot_parallel%")
      .execute();
    expect(rows).toEqual([{ parallel_run: true }, { parallel_run: true }]);
  });
});

describe("a parallel-run session attributed after cutover leaves the parallel run", () => {
  async function unattributed(id: string) {
    await conn
      .insertInto("coach_leaders")
      .values({
        slug: A,
        email: `${A}@example.test`,
        name: "Parallel Leader",
        title_match: ["harbor study"],
        created_at: "2026-01-01 00:00:00",
      })
      .onConflict((oc) => oc.column("email").doNothing())
      .execute();
    await conn
      .insertInto("coach_intake_sessions")
      .values({
        source_session_id: id,
        coach_id: null,
        matched_by: "unresolved",
        title: "Harbor study week 3",
        session_date: "2026-10-08",
        state: "observed",
        parallel_run: true,
      })
      .execute();
  }
  const parallelRun = async (id: string) =>
    (
      await conn
        .selectFrom("coach_intake_sessions")
        .select(["coach_id", "parallel_run"])
        .where("source_session_id", "=", id)
        .executeTakeFirstOrThrow()
    ).parallel_run;

  beforeEach(clear);
  afterEach(async () => {
    delete process.env[COACH_PIPELINE_LIVE];
    await clear();
  });

  it("attributed by its keywords after cutover, it can be released", async () => {
    process.env[COACH_PIPELINE_LIVE] = "true";
    await unattributed("ff-parallel-late");
    await reattributeUnresolved(Database);
    expect(await parallelRun("ff-parallel-late")).toBe(false);
  });

  it("assigned by an admin after cutover, it can be released", async () => {
    process.env[COACH_PIPELINE_LIVE] = "true";
    await unattributed("ff-parallel-late");
    await conn
      .updateTable("coach_intake_sessions")
      .set({ title: "untitled" })
      .where("source_session_id", "=", "ff-parallel-late")
      .execute();
    expect(
      await reattributeSession(Database, "ff-parallel-late", A, null),
    ).toMatchObject({ ok: true });
    expect(await parallelRun("ff-parallel-late")).toBe(false);
  });

  it("a notetaker shadow session attributed after cutover, by keywords or by an admin, stays in it", async () => {
    process.env[COACH_PIPELINE_LIVE] = "true";
    await unattributed("notetaker:bot_parallelK");
    await unattributed("notetaker:bot_parallelM");
    await conn
      .updateTable("coach_intake_sessions")
      .set({ source: "notetaker", shadow: true })
      .where("source_session_id", "like", "notetaker:bot_parallel%")
      .execute();
    await conn
      .updateTable("coach_intake_sessions")
      .set({ title: "untitled" })
      .where("source_session_id", "=", "notetaker:bot_parallelM")
      .execute();
    await reattributeUnresolved(Database);
    expect(
      await reattributeSession(Database, "notetaker:bot_parallelM", A, null),
    ).toMatchObject({ ok: true });
    for (const id of ["notetaker:bot_parallelK", "notetaker:bot_parallelM"]) {
      const row = await conn
        .selectFrom("coach_intake_sessions")
        .select(["coach_id", "parallel_run", "class_key"])
        .where("source_session_id", "=", id)
        .executeTakeFirstOrThrow();
      expect(row.coach_id).toBe(A);
      expect(row.parallel_run).toBe(true);
      // Moved by an admin, it is keyed to the new leader's class like the
      // bot's copy, so the comparison still pairs the two.
      if (id.endsWith("M")) expect(row.class_key).toBe(`group:${A}`);
    }
  });

  it("attributed during the parallel run, it stays in it", async () => {
    await unattributed("ff-parallel-late");
    await reattributeUnresolved(Database);
    expect(await parallelRun("ff-parallel-late")).toBe(true);
  });

  it("attributed after cutover to a leader the host reported that day, it stays in it", async () => {
    process.env[COACH_PIPELINE_LIVE] = "true";
    await unattributed("ff-parallel-late");
    await host(A, "2026-10-08", 78, twelve([4]));
    await reattributeUnresolved(Database);
    expect(await parallelRun("ff-parallel-late")).toBe(true);
  });
});
