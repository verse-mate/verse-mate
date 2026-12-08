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

const DEFAULT_LANGUAGE = "en";
const SEARCH_LIMIT = 50;

const escapeLike = (word: string) => word.replace(/[\\%_]/g, (c) => `\\${c}`);

export class ReadingPlansRepository {
  constructor(private readonly database: db) {}

  private get conn() {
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

  async requiredPositions(planId: number): Promise<Map<number, number[]>> {
    const rows = await this.conn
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
        "reading_plan_days.day_number",
        sql<boolean>`reading_plan_days.devotional_text IS NOT NULL`.as(
          "has_devotional",
        ),
        "reading_plan_segments.position",
      ])
      .where("reading_plan_days.plan_id", "=", planId)
      .orderBy("reading_plan_days.day_number")
      .orderBy("reading_plan_segments.position")
      .execute();
    const required = new Map<number, number[]>();
    for (const row of rows) {
      let positions = required.get(row.day_number);
      if (!positions) {
        positions = row.has_devotional ? [0] : [];
        required.set(row.day_number, positions);
      }
      if (row.position !== null) positions.push(row.position);
    }
    return required;
  }
}
