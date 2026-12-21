import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  type SeedDevotionals,
  type SeedPlan,
  loadDevotionals,
  loadReadingPlanSeed,
} from "database/data/reading-plans/load";
import shared from "../shared/shared.plugin";
import { validateDevotional } from "./devotional-validation";

const conn = shared.store.db.getOrCreateConnection();
const { plans, shelves } = loadReadingPlanSeed();
const devotionals = loadDevotionals();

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

async function bookIds() {
  const rows = await conn
    .selectFrom("books")
    .select(["book_id", "name"])
    .execute();
  return new Map(rows.map((row) => [row.name, row.book_id]));
}

async function devotionalProblems(files: SeedDevotionals[]) {
  const books = await bookIds();
  const lastVerse = await verseCounts();
  const problems: string[] = [];
  for (const file of files) {
    const plan = plans.find((p) => p.slug === file.slug);
    if (!plan) {
      problems.push(`${file.slug}: no plan has this slug`);
      continue;
    }
    if (file.credit !== "VerseMate")
      problems.push(`${file.slug}: the credit is not VerseMate`);
    for (const [dayNumber, devotional] of Object.entries(file.days)) {
      const where = `${file.slug} day ${dayNumber}`;
      const day = plan.days.find((d) => String(d.day_number) === dayNumber);
      if (!day) {
        problems.push(`${where}: the plan has no such day`);
        continue;
      }
      for (const problem of validateDevotional({
        text: devotional.text,
        day,
        books,
        verseCounts: lastVerse,
      }))
        problems.push(`${where}: ${problem}`);
    }
  }
  return problems;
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

  it("match the files the latest seed migration applied", () => {
    expect(
      seedHash(),
      "The reading plan seed files changed after the migration that inserts them. Databases that already ran it keep the old plans: write a new migration that applies the change, then update SEED_HASH_AT_MIGRATION.",
    ).toBe(SEED_HASH_AT_MIGRATION);
  });

  it("give every devotional present an existing plan day and pass the devotional check", async () => {
    expect(await devotionalProblems(devotionals)).toEqual([]);
  });
});

describe("the devotional seed check", () => {
  const hopeDay1 = plans.find((p) => p.slug === "hope")?.days[0];
  const filler = (words: number) =>
    Array.from({ length: words }, (_, i) => `word${i}`).join(" ");
  const valid = [
    `# ${hopeDay1?.title}`,
    `Hope rests on what God has already done (Romans 5:1). ${filler(60)}`,
    `Suffering is not wasted (Romans 5:3-4). ${filler(50)}`,
    `God's love has been poured out (Romans 5:5). ${filler(40)}`,
    "> Where does your hope rest today?",
  ].join("\n\n");
  const hope = (days: SeedDevotionals["days"]): SeedDevotionals[] => [
    { slug: "hope", credit: "VerseMate", days },
  ];

  it("accepts a valid devotional on an existing day", async () => {
    expect(await devotionalProblems(hope({ "1": { text: valid } }))).toEqual(
      [],
    );
  });

  it("rejects a devotional for a day the plan does not have", async () => {
    expect(await devotionalProblems(hope({ "8": { text: valid } }))).toEqual([
      "hope day 8: the plan has no such day",
    ]);
  });

  it("accepts a short Scripture phrase in a sentence that cites its verse", async () => {
    const quoted = valid.replace(
      "Suffering is not wasted",
      'Paul says "suffering produces endurance"',
    );
    expect(await devotionalProblems(hope({ "1": { text: quoted } }))).toEqual(
      [],
    );
  });

  it("rejects a devotional quoting a phrase of more than 12 words", async () => {
    const phrase = filler(13);
    const quoted = valid.replace(
      "Suffering is not wasted",
      `Paul says "${phrase}"`,
    );
    expect(await devotionalProblems(hope({ "1": { text: quoted } }))).toEqual([
      `hope day 1: quotes "${phrase}", longer than 12 words`,
    ]);
  });

  it("rejects a devotional file whose credit is not VerseMate", async () => {
    expect(
      await devotionalProblems([
        { slug: "hope", credit: "Written by AI", days: {} },
      ]),
    ).toEqual(["hope: the credit is not VerseMate"]);
  });

  it("rejects a devotional file for a plan that does not exist", async () => {
    expect(
      await devotionalProblems([
        { slug: "no-such-plan", credit: "VerseMate", days: {} },
      ]),
    ).toEqual(["no-such-plan: no plan has this slug"]);
  });
});
