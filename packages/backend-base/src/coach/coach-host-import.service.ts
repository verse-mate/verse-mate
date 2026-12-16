import { sql } from "kysely";

import type { db } from "../shared/shared.plugin";
import { coachPipelineLive } from "./coach-cutover";
import { legacySourceSessionId, reportToRow } from "./coach-store.transform";
import type { CoachReportRow } from "./coach-store.transform";
import { CoachService } from "./coach.service";
import { CoachReportsRepository } from "./repository/coach-reports.repository";
import { CoachRepository } from "./repository/coach.repository";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface HostEntry {
  slug: string;
  reports: Array<Record<string, unknown>>;
  monthlySummaries?: Record<string, unknown>;
}

export interface HostNarratives {
  narratives: Record<string, { executiveSummary?: unknown; trends?: unknown }>;
}

export interface MonthsAnswer {
  added: string[];
  changed: string[];
  unchanged: string[];
}

export interface HostImportAnswer {
  leader: string | null;
  refusal: string | null;
  added: string[];
  changed: string[];
  unchanged: string[];
  notWritten: Array<{ id: string; reason: string }>;
  storeOnly: string[];
  months: MonthsAnswer;
  version: string | null;
  reportCount: number | null;
}

const emptyMonths = (): MonthsAnswer => ({
  added: [],
  changed: [],
  unchanged: [],
});

function blank(
  leader: string | null,
  refusal: string | null,
): HostImportAnswer {
  return {
    leader,
    refusal,
    added: [],
    changed: [],
    unchanged: [],
    notWritten: [],
    storeOnly: [],
    months: emptyMonths(),
    version: null,
    reportCount: null,
  };
}

const refused = (leader: string | null, refusal: string) =>
  blank(leader, refusal);

export class CoachHostImportService {
  private readonly reports: CoachReportsRepository;
  private readonly roster: CoachRepository;

  constructor(
    private readonly database: db,
    private readonly log: (line: string) => void = console.log,
  ) {
    this.reports = new CoachReportsRepository(database);
    this.roster = new CoachRepository(database);
  }

  async importEntry(
    entry: HostEntry,
    caller: string,
  ): Promise<HostImportAnswer> {
    const leader = await this.roster.findLeaderBySlug(entry.slug);
    if (!leader) return refused(entry.slug, "unknown-leader");

    const rows: CoachReportRow[] = [];
    const seen = new Set<string>();
    for (const report of entry.reports) {
      const id = typeof report.id === "string" ? report.id : "";
      const date = typeof report.date === "string" ? report.date : "";
      if (!id || !DATE.test(date))
        return refused(
          entry.slug,
          `report-without-id-or-date: ${id || "(no id)"} ${date || "(no date)"}`,
        );
      if (seen.has(id)) return refused(entry.slug, `duplicate-id: ${id}`);
      seen.add(id);
      const row = reportToRow(entry.slug, report);
      const assembled = { ...row.summary, ...row.metrics, ...row.body };
      const missing = CoachService.REQUIRED_REPORT_FIELDS.filter(
        (field) => (assembled as Record<string, unknown>)[field] === undefined,
      );
      if (missing.length > 0)
        return refused(
          entry.slug,
          `missing-field: ${id} lacks ${missing.join(", ")}`,
        );
      rows.push(row);
    }
    const monthly = Object.entries(entry.monthlySummaries ?? {});
    for (const [month] of monthly)
      if (!MONTH.test(month)) return refused(entry.slug, `bad-month: ${month}`);

    const live = coachPipelineLive();
    const answer = blank(entry.slug, null);

    await this.reports.transaction(async (trx) => {
      for (const row of rows) {
        const stored = await trx
          .selectFrom("coach_reports")
          .select([
            "id",
            "coach_id",
            sql<boolean>`(summary, metrics, body, session_date::text) IS NOT DISTINCT FROM (${JSON.stringify(row.summary)}::jsonb, ${JSON.stringify(row.metrics)}::jsonb, ${JSON.stringify(row.body)}::jsonb, ${row.session_date})`.as(
              "same",
            ),
          ])
          .where("id", "=", row.id)
          .executeTakeFirst();

        if (stored) {
          if (stored.coach_id !== row.coach_id) {
            answer.notWritten.push({
              id: row.id,
              reason: "id-belongs-to-another-leader",
            });
          } else if (stored.same) {
            answer.unchanged.push(row.id);
          } else {
            await trx
              .updateTable("coach_reports")
              .set({
                session_date: row.session_date,
                summary: row.summary,
                metrics: row.metrics,
                body: row.body,
                updated_at: new Date(),
              })
              .where("id", "=", row.id)
              .execute();
            answer.changed.push(row.id);
          }
          continue;
        }

        if (live) {
          answer.notWritten.push({ id: row.id, reason: "pipeline-live" });
          continue;
        }

        const taken = new Set(
          (
            await trx
              .selectFrom("coach_reports")
              .select("source_session_id")
              .where(
                "source_session_id",
                "like",
                `${legacySourceSessionId(row.coach_id, row.session_date)}%`,
              )
              .execute()
          ).map((r) => r.source_session_id),
        );
        let ordinal = 0;
        while (
          taken.has(
            legacySourceSessionId(row.coach_id, row.session_date, ordinal),
          )
        )
          ordinal += 1;
        await trx
          .insertInto("coach_reports")
          .values({
            id: row.id,
            coach_id: row.coach_id,
            session_date: row.session_date,
            source_session_id: legacySourceSessionId(
              row.coach_id,
              row.session_date,
              ordinal,
            ),
            legacy_ids: [],
            summary: row.summary,
            metrics: row.metrics,
            body: row.body,
          })
          .execute();
        answer.added.push(row.id);
      }

      for (const [month, summary] of monthly) {
        const written = await trx
          .insertInto("coach_monthly_leader_summaries")
          .values({
            coach_id: entry.slug,
            month,
            summary: JSON.stringify(summary),
          })
          .onConflict((oc) =>
            oc
              .columns(["coach_id", "month"])
              .doUpdateSet({
                summary: JSON.stringify(summary),
                updated_at: new Date(),
              })
              .where(
                sql`coach_monthly_leader_summaries.summary`,
                "is distinct from",
                sql`${JSON.stringify(summary)}::jsonb`,
              ),
          )
          .returning(sql<boolean>`(xmax = 0)`.as("inserted"))
          .executeTakeFirst();
        if (!written) answer.months.unchanged.push(month);
        else if (written.inserted) answer.months.added.push(month);
        else answer.months.changed.push(month);
      }

      const stored = await trx
        .selectFrom("coach_reports")
        .select("id")
        .where("coach_id", "=", entry.slug)
        .where("source_session_id", "like", "legacy:%")
        .execute();
      answer.storeOnly = stored.map((r) => r.id).filter((id) => !seen.has(id));
      answer.storeOnly.sort();

      const wrote =
        answer.added.length +
          answer.changed.length +
          answer.months.added.length +
          answer.months.changed.length >
        0;
      if (wrote) {
        const meta = await this.reports.bumpMeta(null, trx);
        answer.version = meta.version;
        answer.reportCount = meta.reportCount;
      }
    });

    if (answer.version === null) {
      const meta = await this.reports.getMeta();
      answer.version = meta?.version ?? null;
      answer.reportCount = meta?.reportCount ?? null;
    }
    if (
      answer.added.length +
        answer.changed.length +
        answer.months.added.length +
        answer.months.changed.length >
      0
    )
      this.log(
        `coach host import by ${caller}: ${entry.slug} added [${answer.added.join(", ")}] changed [${answer.changed.join(", ")}] months added [${answer.months.added.join(", ")}] changed [${answer.months.changed.join(", ")}]`,
      );
    return answer;
  }

  async isLive(
    reportId: string,
  ): Promise<{ live: boolean; leader: string | null }> {
    const row = await this.database
      .getOrCreateConnection()
      .selectFrom("coach_reports")
      .select(["coach_id", "held"])
      .where((eb) =>
        eb.or([
          eb("id", "=", reportId),
          eb(sql`${reportId}`, "=", sql`any(legacy_ids)`),
        ]),
      )
      .where("source_session_id", "not like", "notetaker:%")
      .executeTakeFirst();
    return {
      live: row !== undefined && !row.held,
      leader: row?.coach_id ?? null,
    };
  }

  async importNarratives(
    body: HostNarratives,
    caller: string,
  ): Promise<HostImportAnswer> {
    const entries = Object.entries(body.narratives);
    for (const [month] of entries)
      if (!MONTH.test(month)) return refused(null, `bad-month: ${month}`);
    const answer = blank(null, null);
    const months = answer.months;
    await this.reports.transaction(async (trx) => {
      for (const [month, narrative] of entries) {
        const summary = JSON.stringify(narrative.executiveSummary ?? []);
        const trends = JSON.stringify(narrative.trends ?? []);
        const written = await trx
          .insertInto("coach_monthly_narratives")
          .values({ month, executive_summary: summary, trends })
          .onConflict((oc) =>
            oc
              .column("month")
              .doUpdateSet({
                executive_summary: summary,
                trends,
                updated_at: new Date(),
              })
              .where(
                sql`(coach_monthly_narratives.executive_summary, coach_monthly_narratives.trends)`,
                "is distinct from",
                sql`(${summary}::jsonb, ${trends}::jsonb)`,
              ),
          )
          .returning(sql<boolean>`(xmax = 0)`.as("inserted"))
          .executeTakeFirst();
        if (!written) months.unchanged.push(month);
        else if (written.inserted) months.added.push(month);
        else months.changed.push(month);
      }
    });
    if (months.added.length + months.changed.length > 0)
      this.log(
        `coach host import by ${caller}: program narratives added [${months.added.join(", ")}] changed [${months.changed.join(", ")}]`,
      );
    return answer;
  }
}
