import { sql } from "kysely";
import type { db } from "../../shared/shared.plugin";

export type Chapter = { book_id: number; chapter_number: number };
export type ChapterKind = "read_at" | "heard_at";

const STRONGS = /^([GH])(\d+)$/;
const HIGHEST_STRONGS = 9999;
const LAST_BOOK = 66;
const LONGEST_BOOK = 150;

const inBibleRange = (chapter: Chapter) =>
  Number.isSafeInteger(chapter.book_id) &&
  Number.isSafeInteger(chapter.chapter_number) &&
  chapter.book_id >= 1 &&
  chapter.book_id <= LAST_BOOK &&
  chapter.chapter_number >= 1 &&
  chapter.chapter_number <= LONGEST_BOOK;

export function normalizeStrongs(raw: string): string | null {
  const match = raw.trim().toUpperCase().match(STRONGS);
  if (!match) return null;
  const number = Number.parseInt(match[2], 10);
  if (number < 1 || number > HIGHEST_STRONGS) return null;
  return `${match[1]}${number.toString().padStart(4, "0")}`;
}

export class BadgeActivityRepository {
  constructor(private readonly db: db) {}

  async existingChapters(chapters: Chapter[]): Promise<Set<string>> {
    if (chapters.length === 0) return new Set();
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("chapters")
      .select(["book_id", "chapter_number"])
      .where((eb) =>
        eb.or(
          chapters.map((chapter) =>
            eb.and([
              eb("book_id", "=", chapter.book_id),
              eb("chapter_number", "=", chapter.chapter_number),
            ]),
          ),
        ),
      )
      .execute();
    return new Set(rows.map((row) => `${row.book_id}:${row.chapter_number}`));
  }

  async recordChapters(userId: string, kind: ChapterKind, chapters: Chapter[]) {
    if (chapters.length === 0) return;
    await this.db
      .getOrCreateConnection()
      .insertInto("user_chapter_activity")
      .values(
        chapters.map((chapter) => ({
          user_id: userId,
          book_id: chapter.book_id,
          chapter_number: chapter.chapter_number,
          [kind]: sql`now()`,
        })),
      )
      .onConflict((oc) =>
        oc.columns(["user_id", "book_id", "chapter_number"]).doUpdateSet({
          [kind]: sql`coalesce(user_chapter_activity.${sql.ref(kind)}, excluded.${sql.ref(kind)})`,
        }),
      )
      .execute();
  }

  async recordWords(userId: string, strongs: string[]) {
    if (strongs.length === 0) return;
    await this.db
      .getOrCreateConnection()
      .insertInto("user_word_lookups")
      .values(strongs.map((word) => ({ user_id: userId, strongs: word })))
      .onConflict((oc) => oc.columns(["user_id", "strongs"]).doNothing())
      .execute();
  }

  async record(
    userId: string,
    input: {
      chapters_read?: Chapter[];
      chapters_heard?: Chapter[];
      words_looked_up?: string[];
    },
  ) {
    const read = input.chapters_read ?? [];
    const heard = input.chapters_heard ?? [];
    const known = await this.existingChapters(
      [...read, ...heard].filter(inBibleRange),
    );
    const split = (chapters: Chapter[]) => {
      const kept = new Map<string, Chapter>();
      const rejected: Chapter[] = [];
      for (const chapter of chapters) {
        const key = `${chapter.book_id}:${chapter.chapter_number}`;
        if (known.has(key)) kept.set(key, chapter);
        else rejected.push(chapter);
      }
      return { kept: [...kept.values()], rejected };
    };
    const readSplit = split(read);
    const heardSplit = split(heard);
    const words = new Set<string>();
    const rejectedWords: string[] = [];
    for (const raw of input.words_looked_up ?? []) {
      const word = normalizeStrongs(raw);
      if (word) words.add(word);
      else rejectedWords.push(raw);
    }

    await this.recordChapters(userId, "read_at", readSplit.kept);
    await this.recordChapters(userId, "heard_at", heardSplit.kept);
    await this.recordWords(userId, [...words]);

    return {
      ...(await this.counts(userId)),
      rejected: {
        chapters_read: readSplit.rejected,
        chapters_heard: heardSplit.rejected,
        words_looked_up: rejectedWords,
      },
    };
  }

  async activity(userId: string) {
    const connection = this.db.getOrCreateConnection();
    const [chapters, words] = await Promise.all([
      connection
        .selectFrom("user_chapter_activity")
        .select(["book_id", "chapter_number", "read_at", "heard_at"])
        .where("user_id", "=", userId)
        .orderBy("book_id")
        .orderBy("chapter_number")
        .execute(),
      connection
        .selectFrom("user_word_lookups")
        .select("strongs")
        .where("user_id", "=", userId)
        .orderBy("strongs")
        .execute(),
    ]);
    const pick = (kind: ChapterKind) =>
      chapters
        .filter((row) => row[kind] !== null)
        .map(({ book_id, chapter_number }) => ({ book_id, chapter_number }));
    return {
      chapters_read: pick("read_at"),
      chapters_heard: pick("heard_at"),
      words_looked_up: words.map((row) => row.strongs),
    };
  }

  async counts(userId: string) {
    const row = await this.db
      .getOrCreateConnection()
      .selectNoFrom((eb) => [
        eb
          .selectFrom("user_chapter_activity")
          .select((inner) => inner.fn.count<string>("read_at").as("n"))
          .where("user_id", "=", userId)
          .as("chapters_read"),
        eb
          .selectFrom("user_chapter_activity")
          .select((inner) => inner.fn.count<string>("heard_at").as("n"))
          .where("user_id", "=", userId)
          .as("chapters_heard"),
        eb
          .selectFrom("user_word_lookups")
          .select((inner) => inner.fn.countAll<string>().as("n"))
          .where("user_id", "=", userId)
          .as("words_looked_up"),
      ])
      .executeTakeFirstOrThrow();
    return {
      chapters_read: Number(row.chapters_read),
      chapters_heard: Number(row.chapters_heard),
      words_looked_up: Number(row.words_looked_up),
    };
  }
}
