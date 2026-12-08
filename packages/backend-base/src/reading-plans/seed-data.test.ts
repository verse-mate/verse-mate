import { describe, expect, it } from "bun:test";
import {
  type SeedPlan,
  loadReadingPlanSeed,
} from "database/data/reading-plans/load";
import shared from "../shared/shared.plugin";

const conn = shared.store.db.getOrCreateConnection();
const { plans, shelves } = loadReadingPlanSeed();

async function verseCounts() {
  const rows = await conn
    .selectFrom("chapters")
    .innerJoin("verses", "verses.chapter_id", "chapters.chapter_id")
    .select(["chapters.book_id", "chapters.chapter_number"])
    .select((eb) => eb.fn.max("verses.verse_number").as("last_verse"))
    .groupBy(["chapters.book_id", "chapters.chapter_number"])
    .execute();
  return new Map(
    rows.map((row) => [
      `${row.book_id}:${row.chapter_number}`,
      Number(row.last_verse),
    ]),
  );
}

function missingPassages(plan: SeedPlan, lastVerse: Map<string, number>) {
  const missing: string[] = [];
  for (const day of plan.days) {
    for (const segment of day.segments) {
      const where = `${plan.slug} day ${day.day_number}`;
      for (
        let chapter = segment.chapter_start;
        chapter <= segment.chapter_end;
        chapter++
      ) {
        if (!lastVerse.has(`${segment.book_id}:${chapter}`))
          missing.push(`${where}: book ${segment.book_id} chapter ${chapter}`);
      }
      const startLast = lastVerse.get(
        `${segment.book_id}:${segment.chapter_start}`,
      );
      const endLast = lastVerse.get(
        `${segment.book_id}:${segment.chapter_end}`,
      );
      if (segment.verse_start != null && segment.verse_end != null) {
        if (
          segment.verse_start < 1 ||
          startLast === undefined ||
          segment.verse_start > startLast ||
          endLast === undefined ||
          segment.verse_end > endLast ||
          (segment.chapter_start === segment.chapter_end &&
            segment.verse_end < segment.verse_start)
        )
          missing.push(
            `${where}: ${segment.book_id} ${segment.chapter_start}:${segment.verse_start}-${segment.chapter_end}:${segment.verse_end}`,
          );
      }
    }
  }
  return missing;
}

describe("the seeded reading plans", () => {
  it("give every plan as many days as its length, numbered from 1", () => {
    for (const plan of plans) {
      expect({
        slug: plan.slug,
        days: plan.days.map((day) => day.day_number),
      }).toEqual({
        slug: plan.slug,
        days: Array.from({ length: plan.duration_days }, (_, i) => i + 1),
      });
      for (const day of plan.days)
        expect(day.segments.length).toBeGreaterThan(0);
    }
  });

  it("name only passages that exist in the Bible", async () => {
    const lastVerse = await verseCounts();
    expect(plans.flatMap((plan) => missingPassages(plan, lastVerse))).toEqual(
      [],
    );
  });

  it("put every plan on a shelf and leave no shelf empty", () => {
    const shelved = new Set(shelves.flatMap((shelf) => shelf.plans));
    expect(
      plans.map((plan) => plan.slug).filter((s) => !shelved.has(s)),
    ).toEqual([]);
    expect(
      [...shelved].filter((s) => !plans.some((p) => p.slug === s)),
    ).toEqual([]);
    for (const shelf of shelves) expect(shelf.plans.length).toBeGreaterThan(0);
  });

  it("list Bible in a Year and M'Cheyne on the year-long shelf, each 365 days", () => {
    const shelf = shelves.find((s) => s.slug === "bible-in-a-year");
    expect(shelf?.plans).toEqual(["bible-in-a-year", "mcheyne"]);
    for (const slug of shelf?.plans ?? [])
      expect(plans.find((p) => p.slug === slug)?.duration_days).toBe(365);
  });

  it("read every chapter exactly once in Bible in a Year, in canonical order", async () => {
    const plan = plans.find((p) => p.slug === "bible-in-a-year");
    const read = plan?.days.flatMap((day) =>
      day.segments.map((s) => {
        expect(s.chapter_start).toBe(s.chapter_end);
        return `${s.book_id}:${s.chapter_start}`;
      }),
    );
    const chapters = await conn
      .selectFrom("chapters")
      .select(["book_id", "chapter_number"])
      .orderBy("book_id")
      .orderBy("chapter_number")
      .execute();
    expect(read).toEqual(
      chapters.map((c) => `${c.book_id}:${c.chapter_number}`),
    );
  });

  it("list day 1 of Bible in a Year as Genesis 1, 2 and 3, with no devotional", () => {
    const day = plans.find((p) => p.slug === "bible-in-a-year")?.days[0];
    expect(day?.title).toBe("Genesis 1-3");
    expect(day?.devotional_text ?? null).toBeNull();
    expect(day?.segments).toEqual([
      { book_id: 1, chapter_start: 1, chapter_end: 1 },
      { book_id: 1, chapter_start: 2, chapter_end: 2 },
      { book_id: 1, chapter_start: 3, chapter_end: 3 },
    ]);
  });

  it("carry no devotional in any seeded plan", () => {
    expect(
      plans.flatMap((p) => p.days.filter((d) => d.devotional_text != null)),
    ).toEqual([]);
  });
});
