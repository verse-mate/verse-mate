import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { db as Database } from "database";

import { COACH_PIPELINE_LIVE } from "./coach-cutover";
import { fixtureReport } from "./coach-fixture";
import { CoachHostImportService } from "./coach-host-import.service";
import { isolateTable } from "./coach-test-tables";
import type { CoachReport } from "./coach.service";

const conn = Database.getOrCreateConnection();
isolateTable("coach_dataset_meta");

const SLUG = "host-import-leader";
const OTHER = "host-import-other";
const EMAIL = "host-import-leader@example.test";
const OTHER_EMAIL = "host-import-other@example.test";
const MONTH = "2033-09";

const lines: string[] = [];
const service = new CoachHostImportService(Database, (l) => lines.push(l));

const report = (id: string, date: string, over: Partial<CoachReport> = {}) =>
  fixtureReport(id, date, 70, over) as unknown as Record<string, unknown>;

const entry = (
  reports: Array<Record<string, unknown>>,
  slug = SLUG,
  monthlySummaries?: Record<string, unknown>,
) => ({ slug, reports, monthlySummaries });

async function clear() {
  await conn
    .deleteFrom("coach_reports")
    .where("coach_id", "in", [SLUG, OTHER])
    .execute();
  await conn
    .deleteFrom("coach_monthly_leader_summaries")
    .where("coach_id", "=", SLUG)
    .execute();
  await conn
    .deleteFrom("coach_monthly_narratives")
    .where("month", "=", MONTH)
    .execute();
  await conn
    .deleteFrom("coach_leaders")
    .where("email", "in", [EMAIL, OTHER_EMAIL])
    .execute();
  await conn.deleteFrom("coach_dataset_meta").execute();
}

async function seedLeader(slug = SLUG, email = EMAIL) {
  await conn
    .insertInto("coach_leaders")
    .values({ slug, email, name: "Host Import Leader" })
    .execute();
}

async function stored(coachId = SLUG) {
  return conn
    .selectFrom("coach_reports")
    .select(["id", "source_session_id", "held"])
    .select((eb) => eb.cast<string>("session_date", "text").as("date"))
    .where("coach_id", "=", coachId)
    .orderBy("id")
    .execute();
}

describe("a host entry is imported as host reports", () => {
  beforeEach(async () => {
    await clear();
    await seedLeader();
    lines.length = 0;
    delete process.env[COACH_PIPELINE_LIVE];
  });
  afterEach(async () => {
    delete process.env[COACH_PIPELINE_LIVE];
    await clear();
  });

  it("writes a new report as a host report under the host's id", async () => {
    const answer = await service.importEntry(
      entry([report("host-a", "2033-09-03")]),
      "admin-1",
    );
    expect(answer.refusal).toBeNull();
    expect(answer.added).toEqual(["host-a"]);
    const rows = await stored();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("host-a");
    expect(rows[0].source_session_id).toBe(`legacy:${SLUG}:2033-09-03`);
    expect(rows[0].held).toBe(false);
  });

  it("an entry imported twice changes nothing the second time and leaves the version", async () => {
    const first = await service.importEntry(
      entry([report("host-a", "2033-09-03")]),
      "admin-1",
    );
    const second = await service.importEntry(
      entry([report("host-a", "2033-09-03")]),
      "admin-1",
    );
    expect(second.added).toEqual([]);
    expect(second.changed).toEqual([]);
    expect(second.unchanged).toEqual(["host-a"]);
    expect(second.version).toBe(first.version);
    expect(lines).toHaveLength(1);
  });

  it("a corrected report replaces its stored copy under the same identity", async () => {
    await service.importEntry(
      entry([report("host-a", "2033-09-03", { topic: "Before" })]),
      "admin-1",
    );
    const answer = await service.importEntry(
      entry([report("host-a", "2033-09-03", { topic: "After" })]),
      "admin-1",
    );
    expect(answer.changed).toEqual(["host-a"]);
    const rows = await conn
      .selectFrom("coach_reports")
      .select("summary")
      .where("id", "=", "host-a")
      .execute();
    expect(rows).toHaveLength(1);
    expect((rows[0].summary as { topic: string }).topic).toBe("After");
  });

  it("two reports on one date keep their own identity whatever the order", async () => {
    const a = report("host-a", "2033-09-03", { topic: "Morning" });
    const b = report("host-b", "2033-09-03", { topic: "Make-up" });
    await service.importEntry(entry([a, b]), "admin-1");
    const flipped = await service.importEntry(entry([b, a]), "admin-1");
    expect(flipped.unchanged.sort()).toEqual(["host-a", "host-b"]);
    const rows = await stored();
    expect(rows.map((r) => r.id)).toEqual(["host-a", "host-b"]);
    expect(rows[0].source_session_id).toBe(`legacy:${SLUG}:2033-09-03`);
    expect(rows[1].source_session_id).toBe(`legacy:${SLUG}:2033-09-03#1`);
  });

  it("an entry holding fewer reports than the store is written and names the store-only ones", async () => {
    await service.importEntry(
      entry([
        report("host-a", "2033-09-03"),
        report("host-b", "2033-09-10"),
        report("host-c", "2033-09-17"),
      ]),
      "admin-1",
    );
    const answer = await service.importEntry(
      entry([report("host-d", "2033-09-24")]),
      "admin-1",
    );
    expect(answer.refusal).toBeNull();
    expect(answer.added).toEqual(["host-d"]);
    expect(answer.storeOnly).toEqual(["host-a", "host-b", "host-c"]);
    expect(await stored()).toHaveLength(4);
  });

  it("a report with a corrected date is a new report and the old copy stays store-only", async () => {
    await service.importEntry(
      entry([report("host-a-0903", "2033-09-03")]),
      "admin-1",
    );
    const answer = await service.importEntry(
      entry([report("host-a-0904", "2033-09-04")]),
      "admin-1",
    );
    expect(answer.added).toEqual(["host-a-0904"]);
    expect(answer.storeOnly).toEqual(["host-a-0903"]);
  });

  it("a leader the roster does not hold is refused by slug and writes nothing", async () => {
    const answer = await service.importEntry(
      entry([report("host-x", "2033-09-03")], "no-such-leader"),
      "admin-1",
    );
    expect(answer.refusal).toBe("unknown-leader");
    expect(answer.leader).toBe("no-such-leader");
    expect(await stored("no-such-leader")).toEqual([]);
  });

  it("a report missing a required field refuses the whole leader", async () => {
    const broken = report("host-b", "2033-09-10");
    broken.score = undefined;
    const answer = await service.importEntry(
      entry([report("host-a", "2033-09-03"), broken]),
      "admin-1",
    );
    expect(answer.refusal).toContain("host-b");
    expect(answer.refusal).toContain("score");
    expect(await stored()).toEqual([]);
  });

  it("a report id that belongs to another leader is not written", async () => {
    await seedLeader(OTHER, OTHER_EMAIL);
    await service.importEntry(
      entry([report("shared-id", "2033-09-03")], OTHER),
      "admin-1",
    );
    const answer = await service.importEntry(
      entry([
        report("shared-id", "2033-09-03"),
        report("host-a", "2033-09-10"),
      ]),
      "admin-1",
    );
    expect(answer.notWritten).toEqual([
      { id: "shared-id", reason: "id-belongs-to-another-leader" },
    ]);
    expect(answer.added).toEqual(["host-a"]);
  });

  it("a parallel-run pipeline report beside the host's does not disturb the import", async () => {
    await conn
      .insertInto("coach_reports")
      .values({
        id: "pipeline-1",
        coach_id: SLUG,
        session_date: "2033-09-03",
        source_session_id: "ff-host-import-1",
        legacy_ids: [],
        summary: {},
        metrics: {},
        body: {},
      })
      .execute();
    const answer = await service.importEntry(
      entry([report("host-a", "2033-09-03")]),
      "admin-1",
    );
    expect(answer.added).toEqual(["host-a"]);
    expect(answer.storeOnly).toEqual([]);
  });

  it("after the cutover a new host report is named, not written, and a correction applies", async () => {
    await service.importEntry(
      entry([report("host-a", "2033-09-03", { topic: "Before" })]),
      "admin-1",
    );
    process.env[COACH_PIPELINE_LIVE] = "true";
    const answer = await service.importEntry(
      entry([
        report("host-a", "2033-09-03", { topic: "After" }),
        report("host-late", "2033-09-10"),
      ]),
      "admin-1",
    );
    expect(answer.changed).toEqual(["host-a"]);
    expect(answer.added).toEqual([]);
    expect(answer.notWritten).toEqual([
      { id: "host-late", reason: "pipeline-live" },
    ]);
    expect((await stored()).map((r) => r.id)).toEqual(["host-a"]);
  });

  it("the import is recorded with its caller and what it wrote", async () => {
    await service.importEntry(
      entry([report("host-a", "2033-09-03")]),
      "admin-7",
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("admin-7");
    expect(lines[0]).toContain("host-a");
  });
});

describe("the host's monthly summaries and narratives", () => {
  beforeEach(async () => {
    await clear();
    await seedLeader();
  });
  afterEach(clear);

  it("a leader's month is written, replaced on change and never removed", async () => {
    const first = await service.importEntry(
      entry([], SLUG, { [MONTH]: { headline: "one" } }),
      "admin-1",
    );
    expect(first.months.added).toEqual([MONTH]);
    const same = await service.importEntry(
      entry([], SLUG, { [MONTH]: { headline: "one" } }),
      "admin-1",
    );
    expect(same.months.unchanged).toEqual([MONTH]);
    const changed = await service.importEntry(
      entry([], SLUG, { [MONTH]: { headline: "two" } }),
      "admin-1",
    );
    expect(changed.months.changed).toEqual([MONTH]);
    const without = await service.importEntry(entry([]), "admin-1");
    expect(without.months).toEqual({ added: [], changed: [], unchanged: [] });
    const rows = await conn
      .selectFrom("coach_monthly_leader_summaries")
      .select("summary")
      .where("coach_id", "=", SLUG)
      .execute();
    expect(rows).toHaveLength(1);
    expect(rows[0].summary).toEqual({ headline: "two" });
  });

  it("a program narrative is written and replaced per month", async () => {
    const first = await service.importNarratives(
      { narratives: { [MONTH]: { executiveSummary: ["a"], trends: [] } } },
      "admin-1",
    );
    expect(first.months.added).toEqual([MONTH]);
    const again = await service.importNarratives(
      { narratives: { [MONTH]: { executiveSummary: ["b"], trends: [] } } },
      "admin-1",
    );
    expect(again.months.changed).toEqual([MONTH]);
  });

  it("a month that is not yyyy-mm is refused and nothing is written", async () => {
    const answer = await service.importEntry(
      entry([], SLUG, { "2033-13": { headline: "x" } }),
      "admin-1",
    );
    expect(answer.refusal).toContain("2033-13");
  });
});
