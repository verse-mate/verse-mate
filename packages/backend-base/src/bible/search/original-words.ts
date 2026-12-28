import { sql } from "kysely";
import type { db } from "../../shared/shared.plugin";

/**
 * Search by a Greek or Hebrew word: "agape", "chesed", or a Strong's number ("G26"). The words
 * come from the lexicon (lemmas); which verses use each comes from original_word_verses, the
 * KJV's Strong's numbers (packages/database/data/original-words), so a word's verses can be read
 * in any English version.
 */

export interface OriginalWord {
  strongs: string;
  lemma: string;
  translit: string | null;
  gloss: string | null;
  /** The English the KJV translates it with, most frequent first (agapē: love, charity) */
  kjvWords: string[];
  language: "greek" | "hebrew";
  verseCount: number;
}

export interface OriginalWordVerse {
  bookId: number;
  bookName: string;
  chapter: number;
  verse: number;
  /** Null when the version has no such verse (a verse some Bibles leave out) */
  text: string | null;
}

export interface OriginalWordVerses {
  strongs: string;
  total: number;
  results: OriginalWordVerse[];
  nextCursor: string | null;
}

interface LexiconEntry {
  strongs: string;
  lemma: string;
  translit: string | null;
  gloss: string | null;
  frequency: number;
  key: string;
  loose: string;
}

/** A transliteration as people type it: no accents, no syllable dots, lower case ("e.lo.him" → "elohim"). */
export const wordKey = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

/** A looser key for spellings that differ ("hesed" for "chesed", "ecclesia" for "ekklesia"). */
export const looseKey = (key: string) =>
  key
    .replace(/[ck]h/g, "h")
    .replace(/ph/g, "f")
    .replace(/k/g, "c")
    .replace(/y/g, "i")
    .replace(/(.)\1+/g, "$1");

/** A Strong's number in any form ("g26", "H01254") as the lexicon keys it ("G0026"), or null. */
export function strongsOf(text: string): string | null {
  const m = text
    .trim()
    .toUpperCase()
    .match(/^([GH])0*(\d{1,4})$/);
  return m ? `${m[1]}${m[2].padStart(4, "0")}` : null;
}

const LEXICON_TTL_MS = 60 * 60 * 1000;
/** Shorter queries would match half the lexicon by its first letters. */
const MIN_PREFIX = 3;
const PAGE = 30;
const MAX_PAGE = 50;

export class OriginalWordSearch {
  private lexicon: LexiconEntry[] | null = null;
  private loadedAt = 0;

  constructor(private readonly db: db) {}

  /** The lexicon's transliterations, read once an hour: about 14,000 short rows. */
  private async entries(): Promise<LexiconEntry[]> {
    if (this.lexicon && Date.now() - this.loadedAt < LEXICON_TTL_MS)
      return this.lexicon;
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("lemmas")
      .select([
        "strongs",
        "lemma",
        "translit",
        "basic_gloss",
        "nt_frequency",
        "ot_frequency",
      ])
      .execute();
    this.lexicon = rows.map((r) => {
      const key = wordKey(r.translit ?? "");
      return {
        strongs: r.strongs,
        lemma: r.lemma,
        translit: r.translit,
        gloss: r.basic_gloss,
        frequency: (r.nt_frequency ?? 0) + (r.ot_frequency ?? 0),
        key,
        loose: looseKey(key),
      };
    });
    this.loadedAt = Date.now();
    return this.lexicon;
  }

  /**
   * The Greek and Hebrew words a query names, best first: a Strong's number, then words spelled
   * exactly so, then words that start with it, each group most frequent first. Only words that
   * some verse uses.
   */
  async findWords(query: string, limit = 5): Promise<OriginalWord[]> {
    const lexicon = await this.entries();
    const number = strongsOf(query);
    const key = wordKey(query);
    const loose = looseKey(key);
    const rank = (e: LexiconEntry) => {
      if (number) return e.strongs === number ? 0 : -1;
      if (!key) return -1;
      if (e.key === key) return 1;
      if (e.loose === loose) return 2;
      if (key.length >= MIN_PREFIX && e.key.startsWith(key)) return 3;
      if (loose.length >= MIN_PREFIX && e.loose.startsWith(loose)) return 4;
      return -1;
    };
    const candidates = lexicon
      .map((e) => ({ e, r: rank(e) }))
      .filter((c) => c.r >= 0)
      .sort((a, b) => a.r - b.r || b.e.frequency - a.e.frequency)
      // a few spare, since words no verse uses are left out below
      .slice(0, limit * 3);
    if (candidates.length === 0) return [];
    const numbers = candidates.map((c) => c.e.strongs);
    const [counts, renderings] = await Promise.all([
      this.counts(numbers),
      this.renderings(numbers),
    ]);
    return candidates
      .filter((c) => (counts.get(c.e.strongs) ?? 0) > 0)
      .slice(0, limit)
      .map(({ e }) => ({
        strongs: e.strongs,
        lemma: e.lemma,
        translit: e.translit,
        gloss: e.gloss,
        kjvWords: renderings.get(e.strongs) ?? [],
        language: e.strongs.startsWith("G") ? "greek" : "hebrew",
        verseCount: counts.get(e.strongs) ?? 0,
      }));
  }

  private async renderings(strongs: string[]): Promise<Map<string, string[]>> {
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("original_word_renderings")
      .select(["strongs", "kjv_words"])
      .where("strongs", "in", strongs)
      .execute();
    return new Map(rows.map((r) => [r.strongs, r.kjv_words]));
  }

  private async counts(strongs: string[]): Promise<Map<string, number>> {
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("original_word_verses")
      .select(["strongs", (eb) => eb.fn.countAll<string>().as("n")])
      .where("strongs", "in", strongs)
      .groupBy("strongs")
      .execute();
    return new Map(rows.map((r) => [r.strongs, Number(r.n)]));
  }

  /**
   * The verses that use a word, in Bible order, with their text in `versionKey`. Pages follow a
   * cursor (the last verse given, "book.chapter.verse"), so a late page costs what the first does.
   * Null when the word is not a Strong's number or the version doesn't exist.
   */
  async verses(
    rawStrongs: string,
    versionKey: string,
    cursor?: string,
    limit = PAGE,
  ): Promise<OriginalWordVerses | null> {
    const strongs = strongsOf(rawStrongs);
    if (!strongs) return null;
    const conn = this.db.getOrCreateConnection();
    const version = await conn
      .selectFrom("bible_versions")
      .select("id")
      .where("version_key", "=", versionKey)
      .executeTakeFirst();
    if (!version) return null;
    const after = (cursor ?? "").match(/^(\d{1,2})\.(\d{1,3})\.(\d{1,3})$/);
    const size = Math.min(Math.max(1, limit), MAX_PAGE);
    const [{ total }, { rows }] = await Promise.all([
      conn
        .selectFrom("original_word_verses")
        .select((eb) => eb.fn.countAll<string>().as("total"))
        .where("strongs", "=", strongs)
        .executeTakeFirstOrThrow(),
      sql<{
        book_id: number;
        book_name: string;
        chapter_number: number;
        verse_number: number;
        text: string | null;
      }>`
        SELECT o.book_id, b.name AS book_name, o.chapter_number, o.verse_number, v.text
        FROM (
          SELECT book_id, chapter_number, verse_number
          FROM original_word_verses
          WHERE strongs = ${strongs}
            ${
              after
                ? sql`AND (book_id, chapter_number, verse_number) >
                      (${Number(after[1])}, ${Number(after[2])}, ${Number(after[3])})`
                : sql``
            }
          ORDER BY book_id, chapter_number, verse_number
          LIMIT ${size + 1}
        ) o
        JOIN books b ON b.book_id = o.book_id
        LEFT JOIN chapters c ON c.book_id = o.book_id AND c.chapter_number = o.chapter_number
        LEFT JOIN verses v ON v.chapter_id = c.chapter_id
          AND v.verse_number = o.verse_number
          AND v.version_id = ${version.id}
        ORDER BY o.book_id, o.chapter_number, o.verse_number
      `.execute(conn),
    ]);
    const page = rows.slice(0, size);
    const last = page[page.length - 1];
    return {
      strongs,
      total: Number(total),
      results: page.map((r) => ({
        bookId: r.book_id,
        bookName: r.book_name,
        chapter: r.chapter_number,
        verse: r.verse_number,
        text: r.text,
      })),
      nextCursor:
        rows.length > size && last
          ? `${last.book_id}.${last.chapter_number}.${last.verse_number}`
          : null,
    };
  }
}
