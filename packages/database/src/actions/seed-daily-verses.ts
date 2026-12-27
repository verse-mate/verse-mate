/**
 * Seed the Verse-of-the-Day curation pool + tag vocabulary (GH-265,
 * migration 20260608000000).
 *
 * Two phases:
 *   1. Upsert the controlled-vocabulary tags (idempotent on slug).
 *   2. Insert the curated verse pool, resolving book NAME → books.book_id and
 *      validating each reference exists in the NASB1995 baseline.
 *
 * IMPORTANT — content coverage: verse *content* is loaded incrementally
 * (the product started with Genesis + Matthew). A curated reference whose
 * verses aren't yet present in NASB1995 is SKIPPED with a warning rather than
 * aborting the whole seed, so the pool always reflects what's actually
 * renderable. Re-running later picks up references once their book loads.
 *
 * Idempotent: a verse already present (same book/chapter/verse range) is
 * skipped; tags upsert on slug.
 *
 *   bun src/actions/seed-daily-verses.ts
 */
import { db } from "../database";

const DEFAULT_VERSION_KEY = "NASB1995";

// Controlled vocabulary (D-27). v1 leans encouraging; heavier themes
// (lament, judgment) can be added later without a redesign.
const TAGS: { slug: string; label: string }[] = [
  { slug: "encouraging", label: "Encouraging" },
  { slug: "hope", label: "Hope" },
  { slug: "wisdom", label: "Wisdom" },
  { slug: "comfort", label: "Comfort" },
  { slug: "courage", label: "Courage" },
  { slug: "peace", label: "Peace" },
  { slug: "joy", label: "Joy" },
  { slug: "gratitude", label: "Gratitude" },
  { slug: "faith", label: "Faith" },
  { slug: "love", label: "Love" },
  { slug: "prayer", label: "Prayer" },
];

interface SeedVerse {
  book: string; // canonical books.name
  chapter: number;
  start: number;
  end?: number;
  tags: string[];
}

// The team's 100 popular verses, most popular first. The web app's Memorize page
// offers the same list; databases seeded earlier got it from migration
// 20261227180000. The admin's Daily Verses page can add and tag verses.
const VERSES: SeedVerse[] = [
  { book: "John", chapter: 3, start: 16, tags: ["love", "hope"] },
  { book: "Jeremiah", chapter: 29, start: 11, tags: ["hope", "encouraging"] },
  { book: "Romans", chapter: 8, start: 28, tags: ["hope", "faith"] },
  { book: "Philippians", chapter: 4, start: 13, tags: ["courage", "faith"] },
  { book: "Genesis", chapter: 1, start: 1, tags: ["wisdom", "faith"] },
  { book: "Proverbs", chapter: 3, start: 5, tags: [] },
  { book: "Proverbs", chapter: 3, start: 6, tags: [] },
  { book: "Romans", chapter: 12, start: 2, tags: [] },
  { book: "Philippians", chapter: 4, start: 6, tags: [] },
  { book: "Matthew", chapter: 28, start: 19, tags: [] },
  { book: "Ephesians", chapter: 2, start: 8, tags: [] },
  { book: "Galatians", chapter: 5, start: 22, tags: [] },
  { book: "Romans", chapter: 12, start: 1, tags: [] },
  { book: "John", chapter: 10, start: 10, tags: [] },
  { book: "Psalms", chapter: 23, start: 1, tags: [] },
  { book: "Psalms", chapter: 46, start: 10, tags: ["peace"] },
  { book: "Ephesians", chapter: 6, start: 12, tags: [] },
  { book: "Galatians", chapter: 2, start: 20, tags: [] },
  { book: "1 John", chapter: 1, start: 9, tags: [] },
  { book: "Romans", chapter: 3, start: 23, tags: [] },
  { book: "John", chapter: 14, start: 6, tags: [] },
  { book: "Matthew", chapter: 28, start: 20, tags: ["comfort", "courage"] },
  { book: "Romans", chapter: 5, start: 8, tags: [] },
  { book: "Philippians", chapter: 4, start: 8, tags: ["wisdom", "peace"] },
  { book: "Philippians", chapter: 4, start: 7, tags: [] },
  { book: "Joshua", chapter: 1, start: 9, tags: ["courage", "faith"] },
  { book: "Isaiah", chapter: 40, start: 31, tags: ["hope", "courage"] },
  { book: "Ephesians", chapter: 2, start: 9, tags: [] },
  { book: "Romans", chapter: 6, start: 23, tags: [] },
  { book: "Galatians", chapter: 5, start: 23, tags: [] },
  { book: "Isaiah", chapter: 53, start: 5, tags: [] },
  { book: "1 Peter", chapter: 3, start: 15, tags: [] },
  { book: "2 Timothy", chapter: 3, start: 16, tags: [] },
  { book: "Matthew", chapter: 6, start: 33, tags: ["faith", "wisdom"] },
  { book: "Hebrews", chapter: 12, start: 2, tags: [] },
  { book: "1 Peter", chapter: 5, start: 7, tags: ["comfort", "peace"] },
  { book: "Ephesians", chapter: 2, start: 10, tags: [] },
  { book: "1 Corinthians", chapter: 10, start: 13, tags: [] },
  { book: "Matthew", chapter: 11, start: 28, tags: [] },
  { book: "Hebrews", chapter: 11, start: 1, tags: ["faith", "hope"] },
  { book: "2 Corinthians", chapter: 5, start: 17, tags: [] },
  { book: "Hebrews", chapter: 13, start: 5, tags: [] },
  { book: "2 Corinthians", chapter: 12, start: 9, tags: ["comfort", "faith"] },
  { book: "Romans", chapter: 10, start: 9, tags: [] },
  { book: "Isaiah", chapter: 41, start: 10, tags: ["courage", "comfort"] },
  { book: "Genesis", chapter: 1, start: 26, tags: [] },
  { book: "Matthew", chapter: 11, start: 29, tags: [] },
  { book: "John", chapter: 16, start: 33, tags: ["courage", "peace"] },
  { book: "Acts", chapter: 1, start: 8, tags: [] },
  { book: "2 Timothy", chapter: 1, start: 7, tags: ["courage"] },
  { book: "Isaiah", chapter: 53, start: 4, tags: [] },
  { book: "2 Corinthians", chapter: 5, start: 21, tags: [] },
  { book: "Romans", chapter: 15, start: 13, tags: ["hope", "joy", "peace"] },
  { book: "John", chapter: 11, start: 25, tags: [] },
  { book: "Hebrews", chapter: 11, start: 6, tags: [] },
  { book: "John", chapter: 5, start: 24, tags: [] },
  { book: "James", chapter: 1, start: 2, tags: [] },
  { book: "Isaiah", chapter: 53, start: 6, tags: [] },
  { book: "Acts", chapter: 2, start: 38, tags: [] },
  { book: "Ephesians", chapter: 3, start: 20, tags: ["faith", "hope"] },
  { book: "Matthew", chapter: 11, start: 30, tags: [] },
  { book: "Genesis", chapter: 1, start: 27, tags: ["love", "hope"] },
  { book: "Colossians", chapter: 3, start: 12, tags: [] },
  { book: "Hebrews", chapter: 12, start: 1, tags: [] },
  { book: "James", chapter: 5, start: 16, tags: [] },
  { book: "Acts", chapter: 17, start: 11, tags: [] },
  { book: "Philippians", chapter: 4, start: 19, tags: ["comfort", "faith"] },
  { book: "John", chapter: 1, start: 1, tags: [] },
  { book: "1 Corinthians", chapter: 6, start: 19, tags: [] },
  { book: "1 John", chapter: 3, start: 16, tags: [] },
  { book: "Psalms", chapter: 133, start: 1, tags: [] },
  { book: "John", chapter: 14, start: 27, tags: ["peace", "comfort"] },
  { book: "Hebrews", chapter: 4, start: 12, tags: [] },
  { book: "John", chapter: 15, start: 13, tags: [] },
  { book: "Micah", chapter: 6, start: 8, tags: [] },
  { book: "Romans", chapter: 10, start: 17, tags: [] },
  { book: "John", chapter: 1, start: 12, tags: [] },
  { book: "James", chapter: 1, start: 12, tags: [] },
  { book: "James", chapter: 1, start: 3, tags: [] },
  { book: "Romans", chapter: 8, start: 38, tags: [] },
  { book: "Romans", chapter: 8, start: 39, tags: [] },
  { book: "Hebrews", chapter: 10, start: 25, tags: [] },
  { book: "2 Peter", chapter: 1, start: 4, tags: [] },
  { book: "Philippians", chapter: 1, start: 6, tags: [] },
  { book: "Psalms", chapter: 133, start: 3, tags: [] },
  { book: "Hebrews", chapter: 4, start: 16, tags: [] },
  { book: "Psalms", chapter: 37, start: 4, tags: ["joy", "faith"] },
  { book: "John", chapter: 3, start: 17, tags: [] },
  { book: "Acts", chapter: 4, start: 12, tags: [] },
  { book: "Isaiah", chapter: 26, start: 3, tags: ["peace", "faith"] },
  { book: "1 Peter", chapter: 2, start: 24, tags: [] },
  { book: "Joshua", chapter: 1, start: 8, tags: [] },
  { book: "Matthew", chapter: 28, start: 18, tags: [] },
  {
    book: "Colossians",
    chapter: 3,
    start: 23,
    tags: ["encouraging", "wisdom"],
  },
  { book: "Matthew", chapter: 22, start: 37, tags: [] },
  { book: "Psalms", chapter: 133, start: 2, tags: [] },
  { book: "Matthew", chapter: 5, start: 16, tags: [] },
  { book: "Isaiah", chapter: 55, start: 8, tags: [] },
  { book: "Hebrews", chapter: 4, start: 15, tags: [] },
  { book: "John", chapter: 13, start: 35, tags: [] },
];

async function main() {
  const conn = db.getOrCreateConnection();

  // Phase 1 — tags (idempotent on slug).
  for (const tag of TAGS) {
    await conn
      .insertInto("daily_verse_tags")
      .values({ slug: tag.slug, label: tag.label, is_active: true })
      .onConflict((oc) =>
        oc
          .column("slug")
          .doUpdateSet({ label: tag.label, updated_at: new Date() }),
      )
      .execute();
  }
  const tagRows = await conn
    .selectFrom("daily_verse_tags")
    .select(["id", "slug"])
    .execute();
  const tagIdBySlug = new Map(tagRows.map((r) => [r.slug, r.id]));
  console.log(`Tags upserted: ${tagRows.length}`);

  // Resolve NASB1995 version id for baseline validation.
  const baseline = await conn
    .selectFrom("bible_versions")
    .where("version_key", "=", DEFAULT_VERSION_KEY)
    .select("id")
    .executeTakeFirst();
  if (!baseline) {
    console.error(
      `Baseline version ${DEFAULT_VERSION_KEY} not found. Aborting.`,
    );
    await db.closeConnection();
    process.exit(1);
  }

  let inserted = 0;
  let skippedExisting = 0;
  let skippedNoContent = 0;
  let skippedNoBook = 0;

  for (const v of VERSES) {
    const end = v.end ?? v.start;

    const book = await conn
      .selectFrom("books")
      .where("name", "=", v.book)
      .select("book_id")
      .executeTakeFirst();
    if (!book) {
      skippedNoBook++;
      console.warn(`  skip (no book): ${v.book} ${v.chapter}:${v.start}`);
      continue;
    }

    const chapter = await conn
      .selectFrom("chapters")
      .where("book_id", "=", book.book_id)
      .where("chapter_number", "=", v.chapter)
      .select("chapter_id")
      .executeTakeFirst();
    if (!chapter) {
      skippedNoContent++;
      console.warn(`  skip (no chapter): ${v.book} ${v.chapter}:${v.start}`);
      continue;
    }

    // Validate every verse in the range exists in the NASB1995 baseline (D-29).
    const present = await conn
      .selectFrom("verses")
      .where("chapter_id", "=", chapter.chapter_id)
      .where("version_id", "=", baseline.id)
      .where("verse_number", ">=", v.start)
      .where("verse_number", "<=", end)
      .select("verse_number")
      .execute();
    const presentNums = new Set(present.map((r) => r.verse_number));
    let complete = true;
    for (let n = v.start; n <= end; n++) {
      if (!presentNums.has(n)) {
        complete = false;
        break;
      }
    }
    if (!complete) {
      skippedNoContent++;
      console.warn(
        `  skip (no NASB content): ${v.book} ${v.chapter}:${v.start}${v.end ? `-${v.end}` : ""}`,
      );
      continue;
    }

    // Idempotency: skip if an identical reference already exists.
    const existing = await conn
      .selectFrom("daily_verses")
      .where("book_id", "=", book.book_id)
      .where("chapter_number", "=", v.chapter)
      .where("verse_start", "=", v.start)
      .where("verse_end", v.end ? "=" : "is", v.end ?? null)
      .select("id")
      .executeTakeFirst();
    if (existing) {
      skippedExisting++;
      continue;
    }

    const verse = await conn
      .insertInto("daily_verses")
      .values({
        book_id: book.book_id,
        chapter_number: v.chapter,
        verse_start: v.start,
        verse_end: v.end ?? null,
        is_active: true,
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    const tagIds = v.tags
      .map((slug) => tagIdBySlug.get(slug))
      .filter((id): id is string => Boolean(id));
    if (tagIds.length > 0) {
      await conn
        .insertInto("daily_verse_to_tag")
        .values(tagIds.map((tag_id) => ({ daily_verse_id: verse.id, tag_id })))
        .execute();
    }
    inserted++;
  }

  console.log(
    `Daily verses seeded — inserted: ${inserted}, already present: ${skippedExisting}, skipped (no content): ${skippedNoContent}, skipped (no book): ${skippedNoBook}. Pool definition size: ${VERSES.length}.`,
  );
  await db.closeConnection();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
