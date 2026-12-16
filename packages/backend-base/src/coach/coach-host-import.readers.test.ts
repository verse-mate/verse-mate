import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { db as Database } from "database";
import { sql } from "kysely";

import { fixtureReport } from "./coach-fixture";
import { CoachHostImportService } from "./coach-host-import.service";
import { endParallelRun, parallelRunComparison } from "./coach-parallel-run";
import { isLegacyReport } from "./coach-review.service";

const conn = Database.getOrCreateConnection();
const SLUG = "host-readers-leader";
const EMAIL = "host-readers-leader@example.test";
const SESSION_WITH_HOST = "ff-host-readers-with";
const SESSION_WITHOUT_HOST = "ff-host-readers-without";

const service = new CoachHostImportService(Database, () => {});

async function clear() {
  await conn
    .deleteFrom("coach_intake_sessions")
    .where("source_session_id", "like", "ff-host-readers-%")
    .execute();
  await conn.deleteFrom("coach_reports").where("coach_id", "=", SLUG).execute();
  await conn.deleteFrom("coach_leaders").where("slug", "=", SLUG).execute();
}

async function parallelSession(id: string, date: string) {
  await conn
    .insertInto("coach_intake_sessions")
    .values({
      source_session_id: id,
      coach_id: SLUG,
      matched_by: "title_match",
      title: "t",
      session_date: date,
      state: "scored",
      parallel_run: true,
    })
    .execute();
}

describe("an imported host report is a host report to every reader", () => {
  beforeEach(async () => {
    await clear();
    await conn
      .insertInto("coach_leaders")
      .values({ slug: SLUG, email: EMAIL, name: "Host Readers" })
      .execute();
    await service.importEntry(
      {
        slug: SLUG,
        reports: [fixtureReport("host-readers-a", "2033-11-05", 70) as never],
      },
      "admin-1",
    );
  });
  afterEach(clear);

  it("carries the leader, date and prefix the upload rule and the intake floor read", async () => {
    const row = await conn
      .selectFrom("coach_reports")
      .select("id")
      .where("source_session_id", "like", "legacy:%")
      .where("coach_id", "=", SLUG)
      .where("session_date", "=", sql<Date>`${"2033-11-05"}::date`)
      .executeTakeFirst();
    expect(row?.id).toBe("host-readers-a");
  });

  it("is a legacy report, so an admin amendment is refused", async () => {
    expect(await isLegacyReport(Database, "host-readers-a")).toBe(true);
  });

  it("at the cutover, only the parallel-run session with no host report leaves the parallel run", async () => {
    await parallelSession(SESSION_WITH_HOST, "2033-11-05");
    await parallelSession(SESSION_WITHOUT_HOST, "2033-11-12");
    const ended = await endParallelRun(Database, [
      SESSION_WITH_HOST,
      SESSION_WITHOUT_HOST,
    ]);
    expect(ended).toBe(1);
    const rows = await conn
      .selectFrom("coach_intake_sessions")
      .select(["source_session_id", "parallel_run"])
      .where("source_session_id", "like", "ff-host-readers-%")
      .execute();
    expect(
      Object.fromEntries(
        rows.map((r) => [r.source_session_id, r.parallel_run]),
      ),
    ).toEqual({ [SESSION_WITH_HOST]: true, [SESSION_WITHOUT_HOST]: false });
  });

  it("the parallel-run comparison reads it as the host's side", async () => {
    await parallelSession(SESSION_WITH_HOST, "2033-11-05");
    const comparison = await parallelRunComparison(Database);
    expect(comparison.unmatched.host.filter((h) => h.coachId === SLUG)).toEqual(
      [{ coachId: SLUG, date: "2033-11-05", reportId: "host-readers-a" }],
    );
  });
});
