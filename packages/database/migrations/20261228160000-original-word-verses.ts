import { type Kysely, sql } from "kysely";
import {
  loadKjvRenderings,
  loadKjvWordIndex,
} from "../data/original-words/load";
import type Database from "../src/models/Database";

/**
 * Which verses use each Greek and Hebrew word: (Strong's number, verse) pairs from the KJV with
 * Strong's numbers (data/original-words). A search for "agape" or "G26" lists the verses from
 * here, in the reader's own version. About 320,000 rows; the primary key serves both the list
 * of a word's verses and its count. original_word_renderings holds the English the KJV gives each
 * word (agapē: love, charity), for words the lexicon has no English gloss for.
 */
const CHUNK = 20000;

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable("original_word_verses")
    .addColumn("strongs", "varchar(5)", (col) => col.notNull())
    .addColumn("book_id", "smallint", (col) => col.notNull())
    .addColumn("chapter_number", "smallint", (col) => col.notNull())
    .addColumn("verse_number", "smallint", (col) => col.notNull())
    .addPrimaryKeyConstraint("original_word_verses_pkey", [
      "strongs",
      "book_id",
      "chapter_number",
      "verse_number",
    ])
    .execute();

  await db.schema
    .createTable("original_word_renderings")
    .addColumn("strongs", "varchar(5)", (col) => col.primaryKey())
    .addColumn("kjv_words", sql`text[]`, (col) => col.notNull())
    .execute();
  const renderings = loadKjvRenderings();
  for (let start = 0; start < renderings.length; start += CHUNK) {
    await db
      .insertInto("original_word_renderings")
      .values(renderings.slice(start, start + CHUNK))
      .execute();
  }

  const rows = loadKjvWordIndex();
  for (let start = 0; start < rows.length; start += CHUNK) {
    const chunk = rows.slice(start, start + CHUNK);
    // One statement per chunk: four arrays unnested, far fewer bind parameters than VALUES rows
    await sql`
      INSERT INTO original_word_verses (strongs, book_id, chapter_number, verse_number)
      SELECT * FROM unnest(
        ${chunk.map((r) => r.strongs)}::varchar[],
        ${chunk.map((r) => r.book_id)}::smallint[],
        ${chunk.map((r) => r.chapter_number)}::smallint[],
        ${chunk.map((r) => r.verse_number)}::smallint[]
      )`.execute(db);
  }
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.schema.dropTable("original_word_renderings").execute();
  await db.schema.dropTable("original_word_verses").execute();
}
