import { type Kysely, sql } from "kysely";
import type Database from "../src/models/Database";

/**
 * Makes the verse-of-the-day pool the team's 100 popular verses, the same list
 * the web app's Memorize page offers. Picks already made are kept: the rest of
 * the old pool is switched off, not deleted, because the history refers to it.
 *
 * On a new database the books are not loaded yet, so nothing is added here;
 * seed-daily-verses.ts holds the same list for that.
 */
// [books.book_id, chapter, verse], most popular first.
const TOP_100: [number, number, number][] = [
  [43, 3, 16],
  [24, 29, 11],
  [45, 8, 28],
  [50, 4, 13],
  [1, 1, 1],
  [20, 3, 5],
  [20, 3, 6],
  [45, 12, 2],
  [50, 4, 6],
  [40, 28, 19],
  [49, 2, 8],
  [48, 5, 22],
  [45, 12, 1],
  [43, 10, 10],
  [19, 23, 1],
  [19, 46, 10],
  [49, 6, 12],
  [48, 2, 20],
  [62, 1, 9],
  [45, 3, 23],
  [43, 14, 6],
  [40, 28, 20],
  [45, 5, 8],
  [50, 4, 8],
  [50, 4, 7],
  [6, 1, 9],
  [23, 40, 31],
  [49, 2, 9],
  [45, 6, 23],
  [48, 5, 23],
  [23, 53, 5],
  [60, 3, 15],
  [55, 3, 16],
  [40, 6, 33],
  [58, 12, 2],
  [60, 5, 7],
  [49, 2, 10],
  [46, 10, 13],
  [40, 11, 28],
  [58, 11, 1],
  [47, 5, 17],
  [58, 13, 5],
  [47, 12, 9],
  [45, 10, 9],
  [23, 41, 10],
  [1, 1, 26],
  [40, 11, 29],
  [43, 16, 33],
  [44, 1, 8],
  [55, 1, 7],
  [23, 53, 4],
  [47, 5, 21],
  [45, 15, 13],
  [43, 11, 25],
  [58, 11, 6],
  [43, 5, 24],
  [59, 1, 2],
  [23, 53, 6],
  [44, 2, 38],
  [49, 3, 20],
  [40, 11, 30],
  [1, 1, 27],
  [51, 3, 12],
  [58, 12, 1],
  [59, 5, 16],
  [44, 17, 11],
  [50, 4, 19],
  [43, 1, 1],
  [46, 6, 19],
  [62, 3, 16],
  [19, 133, 1],
  [43, 14, 27],
  [58, 4, 12],
  [43, 15, 13],
  [33, 6, 8],
  [45, 10, 17],
  [43, 1, 12],
  [59, 1, 12],
  [59, 1, 3],
  [45, 8, 38],
  [45, 8, 39],
  [58, 10, 25],
  [61, 1, 4],
  [50, 1, 6],
  [19, 133, 3],
  [58, 4, 16],
  [19, 37, 4],
  [43, 3, 17],
  [44, 4, 12],
  [23, 26, 3],
  [60, 2, 24],
  [6, 1, 8],
  [40, 28, 18],
  [51, 3, 23],
  [40, 22, 37],
  [19, 133, 2],
  [40, 5, 16],
  [23, 55, 8],
  [58, 4, 15],
  [43, 13, 35],
];

/** The updated_at given to every row changed here, so `down` can put back exactly those. */
const MARK = "2026-12-27 12:00:00";

const top100 = sql`(VALUES ${sql.join(
  TOP_100.map(([b, c, v]) => sql`(${b}::int, ${c}::int, ${v}::int)`),
)}) AS top (book_id, chapter_number, verse_start)`;

export async function up(db: Kysely<Database>): Promise<void> {
  const isTop = sql`EXISTS (SELECT 1 FROM ${top100}
    WHERE top.book_id = dv.book_id AND top.chapter_number = dv.chapter_number
      AND top.verse_start = dv.verse_start
      AND COALESCE(dv.verse_end, dv.verse_start) = dv.verse_start)`;

  await sql`UPDATE daily_verses dv SET is_active = false, updated_at = ${MARK}::timestamp
    WHERE dv.is_active AND NOT ${isTop}`.execute(db);
  await sql`UPDATE daily_verses dv SET is_active = true, updated_at = ${MARK}::timestamp
    WHERE NOT dv.is_active AND ${isTop}`.execute(db);
  await sql`INSERT INTO daily_verses (book_id, chapter_number, verse_start, is_active, updated_at)
    SELECT top.book_id, top.chapter_number, top.verse_start, true, ${MARK}::timestamp
    FROM ${top100}
    JOIN books ON books.book_id = top.book_id
    WHERE NOT EXISTS (SELECT 1 FROM daily_verses dv
      WHERE dv.book_id = top.book_id AND dv.chapter_number = top.chapter_number
        AND dv.verse_start = top.verse_start
        AND COALESCE(dv.verse_end, dv.verse_start) = dv.verse_start)`.execute(
    db,
  );
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`UPDATE daily_verses SET is_active = NOT is_active, updated_at = CURRENT_TIMESTAMP
    WHERE updated_at = ${MARK}::timestamp`.execute(db);
}
