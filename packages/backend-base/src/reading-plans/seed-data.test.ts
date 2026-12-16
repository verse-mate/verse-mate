import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  type SeedPlan,
  loadReadingPlanSeed,
} from "database/data/reading-plans/load";
import shared from "../shared/shared.plugin";

const conn = shared.store.db.getOrCreateConnection();
const { plans, shelves } = loadReadingPlanSeed();

const SEED_HASH_AT_MIGRATION =
  "abf973f2bb787fefa234aab903d1b9c5062e5df66a1812ffaa132d2d7aefa675";

function seedHash() {
  const directory = path.dirname(
    Bun.resolveSync("database/data/reading-plans/load", import.meta.dir),
  );
  const hash = createHash("sha256");
  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort())
    hash
      .update(file)
      .update("\0")
      .update(readFileSync(path.join(directory, file)));
  return hash.digest("hex");
}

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

  it.each(["bible-in-a-year", "bible-in-90-days"])(
    "read every chapter exactly once in %s, in canonical order",
    async (slug) => {
      const plan = plans.find((p) => p.slug === slug);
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
    },
  );

  it("match the files the latest seed migration, 20261216120000, applied", () => {
    expect(
      seedHash(),
      "The reading plan seed files changed after the migration that inserts them. Databases that already ran it keep the old plans: write a new migration that applies the change, then update SEED_HASH_AT_MIGRATION.",
    ).toBe(SEED_HASH_AT_MIGRATION);
  });

  it("carry no devotional in any seeded plan", () => {
    expect(
      plans.flatMap((p) => p.days.filter((d) => d.devotional_text != null)),
    ).toEqual([]);
  });
});
