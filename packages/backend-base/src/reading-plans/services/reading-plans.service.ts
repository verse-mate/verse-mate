import { sql } from "kysely";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../common/errors";
import { FEATURE_FLAGS } from "../../feature-flags/feature-flags.registry";
import type { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { normalizeLanguageCode } from "../../lemmas/lemma-language";
import { takeOut } from "../../plan-groups/leaving";
import {
  type Group,
  groupOfRun,
  groupsOfRuns,
  holdGroup,
  moveDates,
  peopleIn,
  removedFrom,
} from "../../plan-groups/membership";
import { noticeJobs } from "../../plan-groups/notices/notice-jobs";
import { GroupRefusal } from "../../plan-groups/plan-groups.errors";
import type { Conn, db } from "../../shared/shared.plugin";
import { dayTitle, passageLabel } from "../passage-label";
import { PLAN_LANGUAGES, devotionalLabel } from "../plan-language";
import {
  addDays,
  catchUpStartDate,
  dayDate,
  dayDue,
  daysBetween,
  lastSevenDays,
  missedDays,
  scheduleStatus,
  startsOn,
  streaks,
} from "../plan-schedule";
import { lockReader } from "../reader-lock";
import {
  type DayRow,
  ReadingPlansRepository,
  type RunRow,
  type SegmentRow,
} from "../repository/reading-plans.repository";

export const BADGE_LEVELS = [1, 3, 5, 10, 25] as const;

type BadgeKind = "plan_started" | "plan_completed";

const DATE_TOLERANCE_DAYS = 1;

export const withCode = <T extends Error & { code: string }>(
  error: T,
  code: string,
) => {
  error.code = code;
  return error;
};

export const isDate = (date: string) =>
  !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && addDays(date, 0) === date;

export function checkToday(today: string, now = new Date()) {
  const serverToday = now.toISOString().slice(0, 10);
  if (
    !isDate(today) ||
    Math.abs(daysBetween(serverToday, today)) > DATE_TOLERANCE_DAYS
  ) {
    throw withCode(
      new ValidationError("Check the date on your device"),
      "DATE_OUT_OF_RANGE",
    );
  }
}

export function badgeLevel(count: number) {
  const reached = BADGE_LEVELS.filter((level) => level <= count);
  const next = BADGE_LEVELS.find((level) => level > count) ?? null;
  return {
    count,
    level: reached.at(-1) ?? null,
    next_level: next,
    remaining: next === null ? null : next - count,
  };
}

export const alreadyFollowing = (subscriptionId: string | undefined) =>
  withCode(
    new ConflictError("You are already following this plan", {
      subscription_id: subscriptionId,
    }),
    "PLAN_ALREADY_ACTIVE",
  );

export const crossed = (kind: BadgeKind, before: number, after: number) =>
  BADGE_LEVELS.filter((level) => level > before && level <= after).map(
    (level) => ({ kind, level }),
  );

const completedDays = (
  required: Map<number, number[]>,
  ticks: { day_number: number; position: number }[],
) => {
  const byDay = new Map<number, Set<number>>();
  for (const tick of ticks) {
    let set = byDay.get(tick.day_number);
    if (!set) {
      set = new Set();
      byDay.set(tick.day_number, set);
    }
    set.add(tick.position);
  }
  const complete = new Set<number>();
  for (const [day, positions] of required) {
    const ticked = byDay.get(day);
    if (ticked && positions.every((position) => ticked.has(position)))
      complete.add(day);
  }
  return { complete, byDay };
};

const percent = (done: number, total: number) =>
  Math.round((done / total) * 100);

export const card = (plan: {
  slug: string;
  title: string;
  duration_days: number;
  cover_style: string;
}) => ({
  slug: plan.slug,
  title: plan.title,
  duration_days: plan.duration_days,
  cover_style: plan.cover_style,
});

function daySegments(day: DayRow, segments: SegmentRow[], language: string) {
  const passages = segments.map((segment) => ({
    position: segment.position,
    kind: "passage" as const,
    label: passageLabel(segment, language),
    book_id: segment.book_id,
    book_name: segment.book_name,
    chapter_start: segment.chapter_start,
    verse_start: segment.verse_start,
    chapter_end: segment.chapter_end,
    verse_end: segment.verse_end,
  }));
  return day.devotional_text === null
    ? passages
    : [
        {
          position: 0 as const,
          kind: "devotional" as const,
          label: devotionalLabel(language),
        },
        ...passages,
      ];
}

export class ReadingPlansService {
  readonly repository: ReadingPlansRepository;

  constructor(
    private readonly database: db,
    private readonly flags: Pick<FeatureFlagsService, "isOn">,
  ) {
    this.repository = new ReadingPlansRepository(database);
  }

  async catalog(lang?: string) {
    return this.repository.shelves(normalizeLanguageCode(lang));
  }

  async search(query: string, lang?: string) {
    const words = query.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return { plans: [] };
    const plans = await this.repository.search(
      normalizeLanguageCode(lang),
      words,
    );
    return { plans: plans.map(card) };
  }

  async plan(slug: string, lang?: string) {
    const language = normalizeLanguageCode(lang);
    const found = await this.repository.planBySlug(slug);
    if (!found) throw new NotFoundError("No reading plan has that name");
    const [plan, days, segments] = await Promise.all([
      this.repository.inLanguage(found, language),
      this.repository.days(found.plan_id, language),
      this.repository.segments(found.plan_id),
    ]);
    const byDay = Map.groupBy(segments, (segment) => segment.day_number);
    return {
      ...card(plan),
      description: plan.description,
      language_code: plan.language_code,
      publisher_name: plan.publisher_name,
      publisher_url: plan.publisher_url,
      days: days.map((day) => ({
        day_number: day.day_number,
        title: dayTitle(day.title, byDay.get(day.day_number) ?? [], language),
        devotional:
          day.devotional_text === null
            ? null
            : {
                text: day.devotional_text,
                credit: day.devotional_credit ?? "",
              },
        segments: daySegments(day, byDay.get(day.day_number) ?? [], language),
      })),
    };
  }

  private get conn() {
    return this.database.getOrCreateConnection();
  }

  async ownRun(
    userId: string,
    subscriptionId: string,
    conn = this.conn,
    lock = false,
  ) {
    const run = await this.repository.run(userId, subscriptionId, conn, lock);
    if (!run) throw new NotFoundError("Reading plan not found");
    if (run.status === "stopped")
      throw withCode(new NotFoundError("This plan was stopped"), "RUN_STOPPED");
    return run;
  }

  refuseCompleted(run: RunRow) {
    if (run.status === "completed")
      throw withCode(
        new ConflictError("This plan is finished and can no longer change"),
        "RUN_COMPLETED",
      );
  }

  private async dayTitles(planId: number, language: string) {
    if (!PLAN_LANGUAGES[language])
      return this.repository.dayTitles(planId, language);
    const [days, segments] = await Promise.all([
      this.repository.dayTitles(planId, language),
      this.repository.segments(planId),
    ]);
    const byDay = Map.groupBy(segments, (segment) => segment.day_number);
    return days.map((day) => ({
      ...day,
      title: dayTitle(day.title, byDay.get(day.day_number) ?? [], language),
    }));
  }

  private async runDetail(run: RunRow, today: string, lang?: string) {
    const conn = this.conn;
    const language = normalizeLanguageCode(lang);
    const plan = await this.repository.inLanguage(
      await this.repository.planById(run.plan_id),
      language,
    );
    const [groupId, removedBy, days, required, ticks] = await Promise.all([
      groupOfRun(conn, run.subscription_id),
      removedFrom(conn, run.subscription_id),
      this.dayTitles(run.plan_id, language),
      this.repository.requiredPositions(run.plan_id, conn),
      this.repository.ticks([run.subscription_id], conn),
    ]);
    const { complete, byDay } = completedDays(required, ticks);
    const active = run.status === "active";
    const duration = plan.duration_days;
    const dates = [run.start_date, today, duration] as const;
    const titles = new Map(days.map((day) => [day.day_number, day.title]));
    return {
      subscription_id: run.subscription_id,
      ...card(plan),
      status: active ? ("active" as const) : ("completed" as const),
      start_date: run.start_date,
      starts_on: active ? startsOn(run.start_date, today) : null,
      end_date: dayDate(run.start_date, duration),
      today,
      day_due: active ? dayDue(...dates) : duration,
      completed_days: complete.size,
      progress_percent: percent(complete.size, duration),
      schedule: active
        ? scheduleStatus(...dates, complete, run.counts_from_day)
        : null,
      group_id: groupId ?? null,
      removed_from: groupId ? null : removedBy ?? null,
      missed_days: active
        ? missedDays(...dates, complete, run.counts_from_day).map((day) => ({
            day_number: day,
            date: dayDate(run.start_date, day),
            title: titles.get(day) ?? "",
          }))
        : [],
      completed_at: run.completed_at?.toISOString() ?? null,
      days: days.map((day) => ({
        day_number: day.day_number,
        date: dayDate(run.start_date, day.day_number),
        title: day.title,
        complete: complete.has(day.day_number),
        ticked: [...(byDay.get(day.day_number) ?? [])].sort((a, b) => a - b),
      })),
    };
  }

  async finishedDays(
    plan: { plan_id: number; duration_days: number },
    runs: { subscription_id: string; status: string }[],
  ) {
    const [required, ticks] = await Promise.all([
      this.repository.requiredPositions(plan.plan_id),
      this.repository.ticks(runs.map((run) => run.subscription_id)),
    ]);
    const ticksByRun = Map.groupBy(ticks, (tick) => tick.subscription_id);
    const everyDay = Array.from(
      { length: plan.duration_days },
      (_, index) => index + 1,
    );
    return new Map(
      runs.map((run) => {
        const { complete } = completedDays(
          required,
          ticksByRun.get(run.subscription_id) ?? [],
        );
        return [
          run.subscription_id,
          run.status === "completed"
            ? everyDay
            : everyDay.filter((day) => complete.has(day)),
        ];
      }),
    );
  }

  async myPlans(userId: string, today: string, lang?: string) {
    checkToday(today);
    const runs = await this.repository.listedRuns(
      userId,
      normalizeLanguageCode(lang),
    );
    const active = runs.filter((run) => run.status === "active");
    const [groups, ticks, requiredByPlan] = await Promise.all([
      groupsOfRuns(
        this.conn,
        runs.map((run) => run.subscription_id),
      ),
      this.repository.ticks(active.map((run) => run.subscription_id)),
      this.repository.requiredPositionsByPlan([
        ...new Set(active.map((run) => run.plan_id)),
      ]),
    ]);
    const ticksByRun = Map.groupBy(ticks, (t) => t.subscription_id);
    const summary = (run: (typeof runs)[number]) => {
      const isActive = run.status === "active";
      const complete = isActive
        ? completedDays(
            requiredByPlan.get(run.plan_id) ?? new Map(),
            ticksByRun.get(run.subscription_id) ?? [],
          ).complete
        : null;
      const done = complete ? complete.size : run.duration_days;
      return {
        subscription_id: run.subscription_id,
        ...card(run),
        status: isActive ? ("active" as const) : ("completed" as const),
        start_date: run.start_date,
        starts_on: isActive ? startsOn(run.start_date, today) : null,
        day_due: isActive
          ? dayDue(run.start_date, today, run.duration_days)
          : run.duration_days,
        completed_days: done,
        progress_percent: percent(done, run.duration_days),
        schedule: complete
          ? scheduleStatus(
              run.start_date,
              today,
              run.duration_days,
              complete,
              run.counts_from_day,
            )
          : null,
        group_id: groups.get(run.subscription_id) ?? null,
        last_read_at: run.last_read_at?.toISOString() ?? null,
        completed_at: run.completed_at?.toISOString() ?? null,
      };
    };
    const completed = runs
      .filter((run) => run.status === "completed")
      .sort(
        (a, b) =>
          (b.completed_at?.getTime() ?? 0) - (a.completed_at?.getTime() ?? 0),
      );
    const { current } = streaks(
      await this.repository.readingDates(userId),
      today,
    );
    return {
      active: active.map(summary),
      completed: completed.map(summary),
      streak: { current },
    };
  }

  async start(userId: string, slug: string, today: string, lang?: string) {
    checkToday(today);
    const plan = await this.repository.planBySlug(slug);
    if (!plan) throw new NotFoundError("No reading plan has that name");
    const alreadyActive = async () => {
      const existing = await this.repository.activeRun(userId, plan.plan_id);
      return alreadyFollowing(existing?.subscription_id);
    };
    const flagOn = await this.flags.isOn(FEATURE_FLAGS.READING_PLANS, userId);
    let opened: { subscriptionId: string; started: number } | null;
    try {
      opened = await this.conn.transaction().execute(async (trx) => {
        await lockReader(trx, userId);
        if (await this.repository.activeRun(userId, plan.plan_id, trx))
          return null;
        if (!flagOn)
          throw withCode(
            new ForbiddenError(
              "Reading Plans are not available on this account yet",
            ),
            "FEATURE_DISABLED",
          );
        return this.repository.openRun(trx, {
          user_id: userId,
          plan_id: plan.plan_id,
          start_date: today,
        });
      });
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
      opened = null;
    }
    if (!opened) throw await alreadyActive();
    const { subscriptionId, started } = opened;
    const run = await this.ownRun(userId, subscriptionId);
    return {
      run: await this.runDetail(run, today, lang),
      badges_earned: crossed("plan_started", started, started + 1),
    };
  }

  async run(
    userId: string,
    subscriptionId: string,
    today: string,
    lang?: string,
  ) {
    checkToday(today);
    return this.runDetail(
      await this.ownRun(userId, subscriptionId),
      today,
      lang,
    );
  }

  async setSegment(
    userId: string,
    subscriptionId: string,
    tick: { day_number: number; position: number; completed: boolean },
    today: string,
  ) {
    checkToday(today);
    const { groupId, ...answer } = await this.conn
      .transaction()
      .execute(async (trx) => {
        await lockReader(trx, userId);
        const run = await this.ownRun(userId, subscriptionId, trx, true);
        this.refuseCompleted(run);
        const required = await this.repository.requiredPositions(
          run.plan_id,
          trx,
        );
        const dayPositions = required.get(tick.day_number);
        if (!dayPositions?.includes(tick.position))
          throw withCode(
            new ValidationError("That plan day has no such segment"),
            "SEGMENT_NOT_IN_PLAN",
          );
        const tickedOf = async () =>
          new Set(
            (
              await this.repository.ticks(
                [subscriptionId],
                trx,
                tick.day_number,
              )
            ).map((row) => row.position),
          );
        const isComplete = (ticked: Set<number>) =>
          dayPositions.every((position) => ticked.has(position));
        const wasComplete = isComplete(await tickedOf());

        if (tick.completed) {
          await trx
            .insertInto("user_reading_plan_progress")
            .values({
              subscription_id: subscriptionId,
              day_number: tick.day_number,
              position: tick.position,
            })
            .onConflict((oc) => oc.doNothing())
            .execute();
          await trx
            .updateTable("user_reading_plans")
            .set({ last_read_at: sql`CURRENT_TIMESTAMP` })
            .where("subscription_id", "=", subscriptionId)
            .execute();
        } else {
          await trx
            .deleteFrom("user_reading_plan_progress")
            .where("subscription_id", "=", subscriptionId)
            .where("day_number", "=", tick.day_number)
            .where("position", "=", tick.position)
            .execute();
        }

        const ticked = await tickedOf();
        const dayComplete = isComplete(ticked);
        const dayCompleted = dayComplete && !wasComplete;
        if (dayCompleted) {
          await trx
            .insertInto("user_reading_days")
            .values({
              user_id: userId,
              reading_date: today,
              subscription_id: subscriptionId,
              day_number: tick.day_number,
            })
            .onConflict((oc) => oc.doNothing())
            .execute();
        } else if (wasComplete && !dayComplete) {
          await trx
            .deleteFrom("user_reading_days")
            .where("subscription_id", "=", subscriptionId)
            .where("day_number", "=", tick.day_number)
            .where("reading_date", "=", sql<Date>`${today}::date`)
            .execute();
        }

        let planCompleted = false;
        const badgesEarned: { kind: BadgeKind; level: number }[] = [];
        if (dayCompleted) {
          const { complete } = completedDays(
            required,
            await this.repository.ticks([subscriptionId], trx),
          );
          if (complete.size === required.size) {
            const before = await this.repository.badgeCounts(userId, trx);
            await trx
              .updateTable("user_reading_plans")
              .set({
                status: "completed",
                completed_at: sql`CURRENT_TIMESTAMP`,
              })
              .where("subscription_id", "=", subscriptionId)
              .execute();
            planCompleted = true;
            badgesEarned.push(
              ...crossed(
                "plan_completed",
                before.completed,
                before.completed + 1,
              ),
            );
          }
        }

        return {
          day_number: tick.day_number,
          ticked: [...ticked].sort((a, b) => a - b),
          day_complete: dayComplete,
          day_completed: dayCompleted,
          plan_completed: planCompleted,
          badges_earned: badgesEarned,
          groupId: dayCompleted && (await groupOfRun(trx, subscriptionId)),
        };
      });
    if (groupId)
      await noticeJobs.tell({
        kind: "read",
        group_id: groupId,
        person_id: userId,
        day_number: tick.day_number,
      });
    return answer;
  }

  private async changeRun<Result>(
    userId: string,
    subscriptionId: string,
    change: (trx: Conn, run: RunRow, group?: Group) => Promise<Result>,
  ): Promise<Result> {
    const groupId = await groupOfRun(this.conn, subscriptionId);
    const changed = await this.conn.transaction().execute(async (trx) => {
      const group = groupId ? await holdGroup(trx, groupId) : undefined;
      await lockReader(trx, userId);
      if ((await groupOfRun(trx, subscriptionId)) !== groupId) return null;
      const run = await this.ownRun(userId, subscriptionId, trx, true);
      this.refuseCompleted(run);
      return { result: await change(trx, run, group) };
    });
    return changed
      ? changed.result
      : this.changeRun(userId, subscriptionId, change);
  }

  async catchUp(
    userId: string,
    subscriptionId: string,
    today: string,
    lang?: string,
  ) {
    checkToday(today);
    const run = await this.changeRun(
      userId,
      subscriptionId,
      async (trx, run, group) => {
        if (group && (await peopleIn(trx, group.id)) > 1)
          throw new GroupRefusal("SHARED_DATES");
        const plan = await this.repository.planById(run.plan_id, trx);
        const { complete } = completedDays(
          await this.repository.requiredPositions(run.plan_id, trx),
          await this.repository.ticks([subscriptionId], trx),
        );
        if (
          missedDays(
            run.start_date,
            today,
            plan.duration_days,
            complete,
            run.counts_from_day,
          ).length === 0
        )
          throw withCode(
            new ConflictError("No day of this plan is missed"),
            "NOTHING_MISSED",
          );
        const startDate = catchUpStartDate(
          today,
          complete,
          run.counts_from_day,
        );
        if (group) await moveDates(trx, group.id, startDate);
        await trx
          .updateTable("user_reading_plans")
          .set({ start_date: startDate })
          .where("subscription_id", "=", subscriptionId)
          .execute();
        return { ...run, start_date: startDate };
      },
    );
    return this.runDetail(run, today, lang);
  }

  async stop(
    userId: string,
    subscriptionId: string,
    today: string,
    deleteComments = false,
  ) {
    checkToday(today);
    await this.changeRun(userId, subscriptionId, async (trx, _run, group) => {
      if (group) await takeOut(trx, group, userId, { deleteComments });
      await trx
        .deleteFrom("user_reading_plan_progress")
        .where("subscription_id", "=", subscriptionId)
        .execute();
      await trx
        .updateTable("user_reading_plans")
        .set({ status: "stopped", stopped_at: sql`CURRENT_TIMESTAMP` })
        .where("subscription_id", "=", subscriptionId)
        .execute();
    });
    return true;
  }

  async streak(userId: string, today: string) {
    checkToday(today);
    const dates = await this.repository.readingDates(userId);
    return {
      ...streaks(dates, today),
      today,
      last_seven: lastSevenDays(dates, today),
    };
  }

  async badges(userId: string, today: string) {
    checkToday(today);
    const { started, completed } = await this.repository.badgeCounts(userId);
    return {
      badges: [
        { kind: "plan_started" as const, ...badgeLevel(started) },
        { kind: "plan_completed" as const, ...badgeLevel(completed) },
      ],
    };
  }
}
