import { sql } from "kysely";
import type { db } from "../../shared/shared.plugin";

export type PlanCardRow = {
  plan_id: number;
  slug: string;
  title: string;
  duration_days: number;
  cover_style: string;
};

export type SegmentRow = {
  day_number: number;
  position: number;
  book_id: number;
  book_name: string;
  chapter_start: number;
  verse_start: number | null;
  chapter_end: number;
  verse_end: number | null;
};

export type DayRow = {
  day_number: number;
  title: string;
  devotional_text: string | null;
  devotional_credit: string | null;
};

export type RunRow = {
  subscription_id: string;
  plan_id: number;
  start_date: string;
  counts_from_day: number;
  status: string;
  completed_at: Date | null;
  last_read_at: Date | null;
  created_at: Date;
};

const DEFAULT_LANGUAGE = "en";
const SEARCH_LIMIT = 50;

const escapeLike = (word: string) => word.replace(/[\\%_]/g, (c) => `\\${c}`);

type Connection = ReturnType<db["getOrCreateConnection"]>;

const runColumns = [
  "user_reading_plans.subscription_id",
  "user_reading_plans.plan_id",
  sql<string>`to_char(user_reading_plans.start_date, 'YYYY-MM-DD')`.as(
    "start_date",
  ),
  "user_reading_plans.counts_from_day",
  "user_reading_plans.status",
  "user_reading_plans.completed_at",
  "user_reading_plans.last_read_at",
  "user_reading_plans.created_at",
] as const;

export class ReadingPlansRepository {
  constructor(private readonly database: db) {}

  private get conn(): Connection {
    return this.database.getOrCreateConnection();
  }

  private cards() {
    return this.conn
      .selectFrom("reading_plans")
      .select([
        "reading_plans.plan_id",
        "reading_plans.slug",
        "reading_plans.title",
        "reading_plans.duration_days",
        "reading_plans.cover_style",
      ])
      .where("reading_plans.is_active", "=", true);
  }

  async catalogLanguage(requested: string | undefined): Promise<string> {
    if (!requested || requested === DEFAULT_LANGUAGE) return DEFAULT_LANGUAGE;
    const any = await this.cards()
      .where("reading_plans.language_code", "=", requested)
      .limit(1)
      .executeTakeFirst();
    return any ? requested : DEFAULT_LANGUAGE;
  }

  async shelves(language: string) {
    const rows = await this.conn
      .selectFrom("reading_plan_shelves")
      .innerJoin(
        "reading_plan_shelf_items",
        "reading_plan_shelf_items.shelf_id",
        "reading_plan_shelves.shelf_id",
      )
      .innerJoin(
        "reading_plans",
        "reading_plans.plan_id",
        "reading_plan_shelf_items.plan_id",
      )
      .select([
        "reading_plan_shelves.slug as shelf_slug",
        "reading_plan_shelves.title as shelf_title",
        "reading_plans.slug",
        "reading_plans.title",
        "reading_plans.duration_days",
        "reading_plans.cover_style",
      ])
      .where("reading_plans.is_active", "=", true)
      .where("reading_plans.language_code", "=", language)
      .orderBy("reading_plan_shelves.position")
      .orderBy("reading_plan_shelf_items.position")
      .execute();
    const shelves: {
      slug: string;
      title: string;
      plans: Omit<PlanCardRow, "plan_id">[];
    }[] = [];
    for (const row of rows) {
      let shelf = shelves.at(-1);
      if (shelf?.slug !== row.shelf_slug) {
        shelf = { slug: row.shelf_slug, title: row.shelf_title, plans: [] };
        shelves.push(shelf);
      }
      shelf.plans.push({
        slug: row.slug,
        title: row.title,
        duration_days: row.duration_days,
        cover_style: row.cover_style,
      });
    }
    return shelves;
  }

  async search(language: string, words: string[]): Promise<PlanCardRow[]> {
    let query = this.cards().where(
      "reading_plans.language_code",
      "=",
      language,
    );
    for (const word of words) {
      const pattern = `%${escapeLike(word)}%`;
      query = query.where((eb) =>
        eb.or([
          eb("reading_plans.title", "ilike", pattern),
          eb("reading_plans.description", "ilike", pattern),
        ]),
      );
    }
    return query.orderBy("reading_plans.title").limit(SEARCH_LIMIT).execute();
  }

  async planBySlug(slug: string) {
    return this.conn
      .selectFrom("reading_plans")
      .selectAll()
      .where("slug", "=", slug)
      .where("is_active", "=", true)
      .executeTakeFirst();
  }

  async planById(planId: number) {
    return this.conn
      .selectFrom("reading_plans")
      .selectAll()
      .where("plan_id", "=", planId)
      .executeTakeFirstOrThrow();
  }

  async days(planId: number): Promise<DayRow[]> {
    return this.conn
      .selectFrom("reading_plan_days")
      .select(["day_number", "title", "devotional_text", "devotional_credit"])
      .where("plan_id", "=", planId)
      .orderBy("day_number")
      .execute();
  }

  async dayTitles(planId: number) {
    return this.conn
      .selectFrom("reading_plan_days")
      .select(["day_number", "title"])
      .where("plan_id", "=", planId)
      .orderBy("day_number")
      .execute();
  }

  async segments(planId: number, dayNumber?: number): Promise<SegmentRow[]> {
    let query = this.conn
      .selectFrom("reading_plan_segments")
      .innerJoin("books", "books.book_id", "reading_plan_segments.book_id")
      .select([
        "reading_plan_segments.day_number",
        "reading_plan_segments.position",
        "reading_plan_segments.book_id",
        "books.name as book_name",
        "reading_plan_segments.chapter_start",
        "reading_plan_segments.verse_start",
        "reading_plan_segments.chapter_end",
        "reading_plan_segments.verse_end",
      ])
      .where("reading_plan_segments.plan_id", "=", planId);
    if (dayNumber !== undefined) {
      query = query.where("reading_plan_segments.day_number", "=", dayNumber);
    }
    return query
      .orderBy("reading_plan_segments.day_number")
      .orderBy("reading_plan_segments.position")
      .execute();
  }

  async requiredPositions(
    planId: number,
    conn: Connection = this.conn,
  ): Promise<Map<number, number[]>> {
    const byPlan = await this.requiredPositionsByPlan([planId], conn);
    return byPlan.get(planId) ?? new Map();
  }

  async requiredPositionsByPlan(
    planIds: number[],
    conn: Connection = this.conn,
  ): Promise<Map<number, Map<number, number[]>>> {
    const byPlan = new Map<number, Map<number, number[]>>();
    if (planIds.length === 0) return byPlan;
    const rows = await conn
      .selectFrom("reading_plan_days")
      .leftJoin("reading_plan_segments", (join) =>
        join
          .onRef(
            "reading_plan_segments.plan_id",
            "=",
            "reading_plan_days.plan_id",
          )
          .onRef(
            "reading_plan_segments.day_number",
            "=",
            "reading_plan_days.day_number",
          ),
      )
      .select([
        "reading_plan_days.plan_id",
        "reading_plan_days.day_number",
        sql<boolean>`reading_plan_days.devotional_text IS NOT NULL`.as(
          "has_devotional",
        ),
        "reading_plan_segments.position",
      ])
      .where("reading_plan_days.plan_id", "in", planIds)
      .orderBy("reading_plan_days.plan_id")
      .orderBy("reading_plan_days.day_number")
      .orderBy("reading_plan_segments.position")
      .execute();
    for (const row of rows) {
      let required = byPlan.get(row.plan_id);
      if (!required) {
        required = new Map();
        byPlan.set(row.plan_id, required);
      }
      let positions = required.get(row.day_number);
      if (!positions) {
        positions = row.has_devotional ? [0] : [];
        required.set(row.day_number, positions);
      }
      if (row.position !== null) positions.push(row.position);
    }
    return byPlan;
  }

  async run(
    userId: string,
    subscriptionId: string,
    conn: Connection = this.conn,
    lock = false,
  ): Promise<RunRow | undefined> {
    let query = conn
      .selectFrom("user_reading_plans")
      .select(runColumns)
      .where("subscription_id", "=", subscriptionId)
      .where("user_id", "=", userId);
    if (lock) query = query.forUpdate();
    return query.executeTakeFirst();
  }

  async activeRun(
    userId: string,
    planId: number,
    conn: Connection = this.conn,
  ) {
    return conn
      .selectFrom("user_reading_plans")
      .select("subscription_id")
      .where("user_id", "=", userId)
      .where("plan_id", "=", planId)
      .where("status", "=", "active")
      .executeTakeFirst();
  }

  async listedRuns(userId: string) {
    return this.conn
      .selectFrom("user_reading_plans")
      .innerJoin(
        "reading_plans",
        "reading_plans.plan_id",
        "user_reading_plans.plan_id",
      )
      .select(runColumns)
      .select([
        "reading_plans.slug",
        "reading_plans.title",
        "reading_plans.duration_days",
        "reading_plans.cover_style",
      ])
      .where("user_reading_plans.user_id", "=", userId)
      .where("user_reading_plans.status", "in", ["active", "completed"])
      .orderBy(sql`user_reading_plans.last_read_at DESC NULLS LAST`)
      .orderBy("user_reading_plans.created_at", "desc")
      .execute();
  }

  async ticks(
    subscriptionIds: string[],
    conn: Connection = this.conn,
    dayNumber?: number,
  ) {
    if (subscriptionIds.length === 0) return [];
    let query = conn
      .selectFrom("user_reading_plan_progress")
      .select(["subscription_id", "day_number", "position"])
      .where("subscription_id", "in", subscriptionIds);
    if (dayNumber !== undefined)
      query = query.where("day_number", "=", dayNumber);
    return query.orderBy("day_number").orderBy("position").execute();
  }

  async readingDates(userId: string): Promise<string[]> {
    const rows = await this.conn
      .selectFrom("user_reading_days")
      .select(
        sql<string>`to_char(reading_date, 'YYYY-MM-DD')`.as("reading_date"),
      )
      .distinct()
      .where("user_id", "=", userId)
      .execute();
    return rows.map((row) => row.reading_date);
  }

  async lockReader(userId: string, conn: Connection) {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`user_reading_plans:${userId}`}, 0))`.execute(
      conn,
    );
  }

  async openRun(
    trx: Connection,
    run: {
      user_id: string;
      plan_id: number;
      start_date: string;
      counts_from_day?: number;
    },
  ) {
    const { started } = await this.badgeCounts(run.user_id, trx);
    const { subscription_id } = await trx
      .insertInto("user_reading_plans")
      .values(run)
      .returning("subscription_id")
      .executeTakeFirstOrThrow();
    return { subscriptionId: subscription_id, started };
  }

  async badgeCounts(userId: string, conn: Connection = this.conn) {
    const row = await conn
      .selectFrom("user_reading_plans")
      .select([
        sql<number>`count(*)::int`.as("started"),
        sql<number>`count(*) FILTER (WHERE status = 'completed')::int`.as(
          "completed",
        ),
      ])
      .where("user_id", "=", userId)
      .executeTakeFirstOrThrow();
    return row;
  }
}
