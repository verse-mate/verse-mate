import type ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import FavoriteTypeEnum from "database/src/models/public/FavoriteTypeEnum";
import type HighlightColorEnum from "database/src/models/public/HighlightColorEnum";
import type { NewVerseHighlights } from "database/src/models/public/VerseHighlights";
import { sql } from "kysely";
import {
  ConflictError,
  InternalServerError,
  NotFoundError,
} from "../../common/errors";
import { safeDbError } from "../../common/safe-db-error";
import type { db } from "../../shared/shared.plugin";
import type { ChapterDto } from "../dto/book/chapter.dto";
import type { LastChapterReadDto } from "../dto/book/last-chapter-read.dto";
import type { RatingDto } from "../dto/book/rating.dto";
import type { CreateHighlightDto } from "../dto/highlight/create-highlight.dto";
import type { DeleteHighlightDto } from "../dto/highlight/delete-highlight.dto";
import type { UpdateHighlightDto } from "../dto/highlight/update-highlight.dto";
import type { UserChapterDto } from "../dto/highlight/user-chapter.dto";
import type { UserDto } from "../dto/user/user.dto";
import { currentDate } from "../utils/custom-date";
import {
  type CharRange,
  asCharRange,
  charRangesOverlap,
  sameCharRange,
  unionOfCharRanges,
} from "../utils/highlight-range";
import { markTextsChanged, oneChangeAtATime } from "./explanations-lock";

const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const MAX_INT4 = 2_147_483_647;

function sqlState(error: unknown): string | undefined {
  const code =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  return typeof code === "string" ? code : undefined;
}

function isInt4Id(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= MAX_INT4;
}

/** Maps a failed highlight insert to the route's `{ success: false }` body. */
function highlightWriteError(error: unknown) {
  if (error instanceof Error) {
    if (error.message.includes("check_valid_char_range")) {
      return {
        highlight: null,
        success: false as const,
        error:
          "Invalid character range: give both start_char and end_char, and within one verse start_char must not exceed end_char.",
      };
    }
    if (error.message.includes("check_valid_verse_range")) {
      return {
        highlight: null,
        success: false as const,
        error:
          "Invalid verse range: start verse must be less than or equal to end verse.",
      };
    }
    if (error.message.includes("check_non_negative_chars")) {
      return {
        highlight: null,
        success: false as const,
        error: "Invalid character positions: positions must be non-negative.",
      };
    }
  }
  throw new InternalServerError("Could not save the highlight");
}

export class BibleRepository {
  constructor(private readonly db: db) {}

  /**
   * Testaments and their books, chapters, verses and explanations.
   *
   * When `versionId` is provided, book names are taken from the per-version
   * localized `version_book_names` table (e.g. "Geneza" for VDC, "Genesi"
   * for RIV, "1. Mose" for SCH51). The LEFT JOIN + COALESCE means missing
   * entries quietly fall back to the canonical English name on books, so
   * incomplete localizations degrade gracefully instead of returning null.
   * When `versionId` is omitted, the legacy English-name behaviour is
   * preserved.
   */
  async getTestaments(versionId?: string | null) {
    const testaments = await this.db
      .getOrCreateConnection()
      .selectFrom("books")
      .leftJoin("chapters", "chapters.book_id", "books.book_id")
      .leftJoin("version_book_names", (join) =>
        join
          .onRef("version_book_names.book_id", "=", "books.book_id")
          .on("version_book_names.version_id", "=", versionId ?? null),
      )
      .select(["books.book_id", "books.testament", "books.genre_id"])
      .select((eb) =>
        eb.fn.coalesce("version_book_names.name", "books.name").as("name"),
      )
      .select((eb) => eb.fn.count("chapters.chapter_id").as("total_chapters"))
      .groupBy(["books.book_id", "version_book_names.name"])
      .orderBy("books.book_id")
      .execute();

    return { testaments: testaments ?? null };
  }

  async getBook({ book_id }: { book_id: number }) {
    const book = await this.db
      .getOrCreateConnection()
      .selectFrom("books")
      .leftJoin("genres", "genres.genre_id", "books.genre_id")
      .where("book_id", "=", book_id)
      .select([
        "books.book_id",
        "books.name",
        "books.testament",
        "genres.genre_id",
        "genres.name as genre_name",
      ])
      .executeTakeFirst();

    return {
      book: book ?? null,
    };
  }

  async getChapter({
    book_id,
    chapter_number,
  }: Pick<ChapterDto, "book_id" | "chapter_number">) {
    const chapter = await this.db
      .getOrCreateConnection()
      .selectFrom("chapters")
      .select(["chapter_id", "chapter_number"])
      .where((eb) =>
        eb.and([
          eb("book_id", "=", book_id),
          eb("chapter_number", "=", chapter_number),
        ]),
      )
      .executeTakeFirst();

    return { chapter: chapter ?? null };
  }

  async getSubtitles({
    chapter_id,
    version_id,
  }: Pick<ChapterDto, "chapter_id"> & { version_id?: string }) {
    let query = this.db
      .getOrCreateConnection()
      .selectFrom("subtitles")
      .where("chapter_id", "=", chapter_id)
      .select(["subtitle", "start_verse", "end_verse"]);

    // If version_id is provided, filter by it
    if (version_id) {
      query = query.where("version_id", "=", version_id);
    }

    const subtitles = await query.orderBy("start_verse", "asc").execute();

    return { subtitles: subtitles ?? null };
  }

  async getVerses({
    chapter_id,
    version_id,
    withTokens = false,
  }: Pick<ChapterDto, "chapter_id"> & {
    version_id: string;
    /**
     * When true, also fetch `verses.tokens` JSONB. Rows where tokens IS
     * NULL still flow through with text only — the service layer decides
     * per-row whether to emit the tagged or legacy shape. Default false
     * keeps the read narrow for the untagged path.
     */
    withTokens?: boolean;
  }) {
    const baseSelect = [
      "verses.verse_number as verseNumber",
      "verses.text",
    ] as const;
    const taggedSelect = [...baseSelect, "verses.tokens"] as const;

    const verses = await this.db
      .getOrCreateConnection()
      .selectFrom("verses")
      .where("chapter_id", "=", chapter_id)
      .where("version_id", "=", version_id)
      .select(withTokens ? taggedSelect : baseSelect)
      .orderBy("verseNumber", "asc")
      .execute();

    return { verses: verses ?? null };
  }

  /**
   * Of the given Strong's numbers, return the subset that has an actual
   * lemma card (a non-empty `basic_gloss`). Used to gate Strong's-tagged
   * rendering so the reader only underlines words the user can actually
   * tap into a definition for — ~12k of the ~14k tagged Strong's numbers
   * have no card content, and underlining those produced empty popovers.
   */
  async getStrongsWithContent(strongs: string[]): Promise<Set<string>> {
    if (strongs.length === 0) return new Set();
    const rows = await this.db
      .getOrCreateConnection()
      .selectFrom("lemmas")
      .where("strongs", "in", strongs)
      .where("basic_gloss", "is not", null)
      .where(sql<boolean>`trim(basic_gloss) <> ''`)
      .select("strongs")
      .execute();
    return new Set(rows.map((r) => r.strongs));
  }

  /**
   * Localized book name for a given version (USFM \h). Falls back to null when
   * the version has no localized name (e.g. NASB1995, which uses books.name).
   */
  async getLocalizedBookName({
    version_id,
    book_id,
  }: {
    version_id: string;
    book_id: number;
  }) {
    const row = await this.db
      .getOrCreateConnection()
      .selectFrom("version_book_names")
      .where("version_id", "=", version_id)
      .where("book_id", "=", book_id)
      .select("name")
      .executeTakeFirst();

    return { name: row?.name ?? null };
  }

  /**
   * Active Bible versions with license/attribution metadata, for the picker
   * and credits screen. Grouped client-side by language_code.
   */
  async getBibleVersions() {
    return this.db
      .getOrCreateConnection()
      .selectFrom("bible_versions")
      .where("is_active", "=", true)
      .select([
        "version_key",
        "version_name",
        "language_code",
        "license",
        "license_url",
        "attribution",
        "testament_coverage",
      ])
      .orderBy("language_code", "asc")
      .orderBy("version_name", "asc")
      .execute();
  }

  async getVersionBykey(versionKey: string) {
    return this.db
      .getOrCreateConnection()
      .selectFrom("bible_versions")
      .where("version_key", "=", versionKey)
      .selectAll()
      .executeTakeFirst();
  }

  async getSpecificVersesByBookNameAndChapter(
    bookName: string,
    chapterNumber: number,
    versionKey: string,
    verseNumbers: number[],
  ) {
    const version = await this.db
      .getOrCreateConnection()
      .selectFrom("bible_versions")
      .where("version_key", "=", versionKey)
      .select("id")
      .executeTakeFirst();

    if (!version) {
      return [];
    }

    const verses = await this.db
      .getOrCreateConnection()
      .selectFrom("verses")
      .innerJoin("chapters", "verses.chapter_id", "chapters.chapter_id")
      .innerJoin("books", "chapters.book_id", "books.book_id")
      .where("books.name", "=", bookName)
      .where("chapters.chapter_number", "=", chapterNumber)
      .where("verses.version_id", "=", version.id)
      .where("verses.verse_number", "in", verseNumbers)
      .select(["verses.text", "verses.verse_number as verseNumber"])
      .execute();

    return verses;
  }

  async getVerseRanges(
    ranges: {
      bookName: string;
      chapterNumber: number;
      startVerse: number;
      endVerse: number;
    }[],
    versionKey: string,
  ) {
    const { rows } = await sql<{
      bookName: string;
      chapterNumber: number;
      verseNumber: number;
      text: string;
    }>`
      SELECT
        books.name AS "bookName",
        chapters.chapter_number AS "chapterNumber",
        verses.verse_number AS "verseNumber",
        verses.text
      FROM unnest(
        ${ranges.map((r) => r.bookName)}::text[],
        ${ranges.map((r) => r.chapterNumber)}::int[],
        ${ranges.map((r) => r.startVerse)}::int[],
        ${ranges.map((r) => r.endVerse)}::int[]
      ) AS wanted (book_name, chapter_number, start_verse, end_verse)
      INNER JOIN books ON books.name = wanted.book_name
      INNER JOIN chapters
        ON chapters.book_id = books.book_id
        AND chapters.chapter_number = wanted.chapter_number
      INNER JOIN bible_versions
        ON bible_versions.version_key = ${versionKey}
      INNER JOIN verses
        ON verses.chapter_id = chapters.chapter_id
        AND verses.version_id = bible_versions.id
        AND verses.verse_number BETWEEN wanted.start_verse AND wanted.end_verse
      ORDER BY verses.verse_number
    `.execute(this.db.getOrCreateConnection());
    return rows;
  }

  async saveExplanation({
    type,
    explanation,
    chapter_id,
    language_code,
  }: {
    type: ExplanationTypeEnum;
    explanation: string;
    chapter_id: number;
    language_code: string;
  }) {
    await this.db
      .getOrCreateConnection()
      .insertInto("explanations")
      .values({
        type,
        explanation,
        chapter_id,
        language_code,
        version: 1,
        is_active: true,
      })
      .onConflict((oc) =>
        oc
          .columns(["chapter_id", "type", "language_code", "version"])
          .doUpdateSet({ explanation, is_active: true }),
      )
      .execute();

    return { success: true };
  }

  async getChapterId({
    book_id,
    chapter_number,
  }: Pick<ChapterDto, "book_id" | "chapter_number">) {
    if (!isInt4Id(book_id) || !isInt4Id(chapter_number)) {
      return { chapter_id: null };
    }
    try {
      const connection = this.db.getOrCreateConnection();

      const chapter = await connection
        .selectFrom("chapters")
        .where("book_id", "=", book_id)
        .where("chapter_number", "=", chapter_number)
        .select("chapter_id")
        .executeTakeFirst();

      return { chapter_id: chapter?.chapter_id ?? null };
    } catch (error) {
      console.error(
        "Repository: Error getting chapter_id:",
        safeDbError(error),
      );
      throw new InternalServerError("Could not read the chapter");
    }
  }

  /**
   * Get chapter by book name and chapter number
   * @param bookName The name of the book
   * @param chapterNumber The chapter number
   * @returns The chapter object or null if not found
   */
  async getChapterByBookNameAndNumber(bookName: string, chapterNumber: number) {
    try {
      const connection = this.db.getOrCreateConnection();

      const chapter = await connection
        .selectFrom("chapters")
        .innerJoin("books", "chapters.book_id", "books.book_id")
        .where("books.name", "=", bookName)
        .where("chapters.chapter_number", "=", chapterNumber)
        .select(["chapters.chapter_id", "chapters.chapter_number"])
        .executeTakeFirst();

      return { chapter: chapter ?? null };
    } catch (error) {
      console.error("Repository: Error getting chapter:", safeDbError(error));
      return { chapter: null };
    }
  }

  /**
   * Get all verses for a chapter by book name and chapter number
   * @param bookName The name of the book
   * @param chapterNumber The chapter number
   * @param versionId The Bible version ID
   * @returns Array of verses for the chapter
   */
  async getChapterVersesByBookNameAndChapter(
    bookName: string,
    chapterNumber: number,
    versionId: string,
  ) {
    try {
      const connection = this.db.getOrCreateConnection();

      const verses = await connection
        .selectFrom("verses")
        .innerJoin("chapters", "verses.chapter_id", "chapters.chapter_id")
        .innerJoin("books", "chapters.book_id", "books.book_id")
        .where("books.name", "=", bookName)
        .where("chapters.chapter_number", "=", chapterNumber)
        .where("verses.version_id", "=", versionId)
        .select(["verses.verse_number as verseNumber", "verses.text"])
        .orderBy("verseNumber", "asc")
        .execute();

      return { verses: verses ?? null };
    } catch (error) {
      console.error(
        "Repository: Error getting chapter verses:",
        safeDbError(error),
      );
      return { verses: [] };
    }
  }

  async getExplanation({
    book_id,
    chapter_number,
    language_code,
    type,
  }: Pick<ChapterDto, "book_id" | "chapter_number"> & {
    language_code: string;
    type?: ExplanationTypeEnum;
  }) {
    // Safely process language_code with null/undefined protection
    const normalizedLanguageCode = language_code?.toLowerCase() || "";
    const base_language_code = normalizedLanguageCode.includes("-")
      ? normalizedLanguageCode.split("-")[0]
      : normalizedLanguageCode;

    const explanation = await this.db
      .getOrCreateConnection()
      .selectFrom("explanations")
      .innerJoin("chapters", "explanations.chapter_id", "chapters.chapter_id")
      .leftJoin(
        "explanation_languages",
        "explanation_languages.language_code",
        "explanations.language_code",
      )
      .select([
        "chapters.book_id",
        "chapters.chapter_number",
        "explanations.type",
        "explanations.explanation",
        "explanations.explanation_id",
        "explanations.language_code",
      ])
      .where((eb) =>
        eb.and([
          eb("chapters.book_id", "=", book_id),
          eb("chapters.chapter_number", "=", chapter_number),
          eb.or([
            eb(
              eb.fn("lower", ["explanations.language_code"]),
              "in",
              [normalizedLanguageCode, base_language_code].filter(Boolean),
            ), // Filter out empty strings
            eb("explanation_languages.is_default", "=", true),
          ]),
          eb("explanations.is_active", "=", true),
          eb.or([
            eb("explanation_languages.is_enabled", "=", true),
            eb("explanation_languages.is_enabled", "is", null), // Allow if no language entry exists
          ]),
          ...(type ? [eb("explanations.type", "=", type)] : []),
        ]),
      )
      .orderBy(
        sql`CASE
          WHEN LOWER(explanations.language_code) = ${normalizedLanguageCode} THEN 0
          WHEN LOWER(explanations.language_code) = ${base_language_code} THEN 1
          ELSE 2
        END`,
      )
      .orderBy("explanations.version", "desc")
      .limit(1)
      .executeTakeFirst();

    return { explanation: explanation };
  }

  /**
   * Last chapter read by user
   */
  async saveLastChapterRead({
    id: user_id,
    book_id,
    chapter_id,
  }: Pick<LastChapterReadDto, "id" | "book_id" | "chapter_id">) {
    try {
      await this.db
        .getOrCreateConnection()
        .insertInto("user_progress")
        .values({
          book_id,
          chapter_id,
          user_id,
        })
        .execute();
      return { success: true };
    } catch {
      return { success: false };
    }
  }

  async checkChapterReadByUser({
    id: user_id,
    book_id,
  }: Pick<LastChapterReadDto, "id" | "book_id">) {
    const isThereLastChapterRead = await this.db
      .getOrCreateConnection()
      .selectFrom("user_progress")
      .where("user_id", "=", user_id)
      .where("book_id", "=", book_id)
      .select(["user_progress_id"])
      .executeTakeFirst();

    return { isThereLastChapterRead: isThereLastChapterRead ?? null };
  }

  async updateLastChapterRead({
    chapter_id,
    user_progress_id,
  }: Pick<LastChapterReadDto, "chapter_id" | "user_progress_id">) {
    try {
      await this.db
        .getOrCreateConnection()
        .updateTable("user_progress")
        .set({
          chapter_id,
          last_visited_at: currentDate(),
        })
        .where("user_progress_id", "=", user_progress_id)
        .execute();
      return { success: true };
    } catch {
      return { success: false };
    }
  }

  async lastChapterReadByUser({ id: user_id }: Pick<UserDto, "id">) {
    const detailsOfTheLastChapterRead = await this.db
      .getOrCreateConnection()
      .selectFrom("user_progress")
      .leftJoin("chapters", "chapters.chapter_id", "user_progress.chapter_id")
      .leftJoin("books", "books.book_id", "chapters.book_id")
      .where("user_id", "=", user_id)
      .select([
        "books.name",
        "books.testament",
        "books.genre_id",
        "chapters.book_id",
        "chapters.chapter_number as chapterNumber",
      ])
      .orderBy("user_progress.last_visited_at", "desc")
      .executeTakeFirst();

    return { detailsOfTheLastChapterRead: detailsOfTheLastChapterRead ?? null };
  }

  /**
   * Rating and explanation
   */
  async saveRating({
    user,
    rating,
    explanation_id,
  }: Pick<RatingDto, "user" | "rating" | "explanation_id">) {
    try {
      await this.db
        .getOrCreateConnection()
        .insertInto("explanation_ratings")
        .values({
          user_id: user.id,
          stars: rating,
          explanation_id: explanation_id,
        })
        .execute();

      return { success: true };
    } catch {
      return { success: false };
    }
  }

  async ratingExists({
    user,
    explanation_id,
  }: Pick<RatingDto, "user" | "explanation_id">) {
    try {
      const ratingExists = await this.db
        .getOrCreateConnection()
        .selectFrom("explanation_ratings")
        .where("explanation_id", "=", explanation_id)
        .where("user_id", "=", user.id)
        .selectAll()
        .executeTakeFirst();
      if (ratingExists) return { exists: true };

      return { exists: false };
    } catch {
      return { exists: false };
    }
  }

  async updateUserRating({
    user,
    explanation_id,
    rating,
  }: Pick<RatingDto, "user" | "rating" | "explanation_id">) {
    try {
      await this.db
        .getOrCreateConnection()
        .updateTable("explanation_ratings")
        .where("explanation_id", "=", explanation_id)
        .where("user_id", "=", user.id)
        .set({
          stars: rating,
        })
        .execute();
      return { updated: true };
    } catch {
      return { updated: false };
    }
  }

  async ratingByUser({
    user,
    explanation_id,
  }: Pick<RatingDto, "user" | "explanation_id">) {
    const userRating = await this.db
      .getOrCreateConnection()
      .selectFrom("explanation_ratings")
      .where("user_id", "=", user.id)
      .where("explanation_id", "=", explanation_id)
      .select(["stars"])
      .executeTakeFirst();

    return { userRating: userRating ?? null };
  }

  async totalUserWhoRated({
    explanation_id,
  }: Pick<RatingDto, "explanation_id">) {
    const totalUserRatings = await this.db
      .getOrCreateConnection()
      .selectFrom("explanation_ratings")
      .where("explanation_id", "=", explanation_id)
      .select((eb) => eb.fn.countAll().as("total_users"))
      .executeTakeFirst();

    return { totalUserRatings: totalUserRatings ?? null };
  }

  async averageRating({ explanation_id }: Pick<RatingDto, "explanation_id">) {
    const averageRating = await this.db
      .getOrCreateConnection()
      .selectFrom("explanation_ratings")
      .where("explanation_id", "=", explanation_id)
      .select((eb) => eb.fn.avg("stars").as("average_rating"))
      .executeTakeFirst();

    return { averageRating: averageRating ?? null };
  }

  /**
   * Favorites
   */
  async getFavorites({ user_id }: { user_id: string }) {
    try {
      const connection = this.db.getOrCreateConnection();
      const favorites = await connection
        .selectFrom("favorites as f")
        .innerJoin("chapters as c", "f.chapter_id", "c.chapter_id")
        .innerJoin("books as b", "c.book_id", "b.book_id")
        .where("f.user_id", "=", user_id)
        .where("f.type", "=", FavoriteTypeEnum.chapter)
        .select([
          "f.favorite_id",
          "c.chapter_number",
          "c.book_id",
          "b.name as book_name",
        ])
        .execute();

      return { favorites };
    } catch (error) {
      console.error("Repository: Error getting favorites:", safeDbError(error));
      if (error instanceof Error) {
        // Check for common database errors
        if (
          error.message.includes("relation") &&
          error.message.includes("does not exist")
        ) {
          console.error("Repository: Schema error - table may not exist");
        } else if (error.message.includes("permission denied")) {
          console.error(
            "Repository: Permission error - check database credentials",
          );
        } else if (error.message.includes("connect")) {
          console.error(
            "Repository: Connection error - check database availability",
          );
        }
      }
      return { favorites: [] };
    }
  }

  async checkFavoriteExists({
    user_id,
    chapter_id,
    insight_type,
  }: UserChapterDto & { insight_type?: string }) {
    let query = this.db
      .getOrCreateConnection()
      .selectFrom("favorites")
      .where("user_id", "=", user_id)
      .where("chapter_id", "=", chapter_id)
      .where("type", "=", FavoriteTypeEnum.chapter);

    // Match on insight_type (NULL for chapter bookmarks, specific value for insight bookmarks)
    if (insight_type) {
      query = query.where("insight_type", "=", insight_type);
    } else {
      query = query.where("insight_type", "is", null);
    }

    const favorite = await query.select("favorite_id").executeTakeFirst();

    return { favorite: favorite ?? null };
  }

  async addFavorite({
    user_id,
    chapter_id,
    insight_type,
  }: UserChapterDto & { insight_type?: string }) {
    try {
      const connection = this.db.getOrCreateConnection();

      await connection
        .insertInto("favorites")
        .values({
          user_id,
          chapter_id,
          type: FavoriteTypeEnum.chapter,
          insight_type: insight_type ?? null,
        })
        .execute();

      return { success: true };
    } catch (error) {
      console.error("Repository: Error adding favorite:", safeDbError(error));
      const state = sqlState(error);
      if (state === UNIQUE_VIOLATION) return { success: true };
      if (state === FOREIGN_KEY_VIOLATION) return { success: false };
      throw new InternalServerError("Could not save the bookmark");
    }
  }

  async removeFavorite({
    user_id,
    chapter_id,
    insight_type,
  }: UserChapterDto & { insight_type?: string }) {
    try {
      const connection = this.db.getOrCreateConnection();

      let query = connection
        .deleteFrom("favorites")
        .where("user_id", "=", user_id)
        .where("chapter_id", "=", chapter_id)
        .where("type", "=", FavoriteTypeEnum.chapter);

      // Match on insight_type (NULL for chapter bookmarks, specific value for insight bookmarks)
      if (insight_type) {
        query = query.where("insight_type", "=", insight_type);
      } else {
        query = query.where("insight_type", "is", null);
      }

      await query.execute();

      return { success: true };
    } catch (error) {
      console.error("Repository: Error removing favorite:", safeDbError(error));
      throw new InternalServerError("Could not remove the bookmark");
    }
  }

  async deleteInactiveExplanations(options: {
    language_code: string;
    bookName?: string;
    chapter?: number | "all";
  }) {
    try {
      console.log(
        "[Admin Deletion] Starting deletion of inactive explanations with options:",
        options,
      );
      const { language_code, bookName, chapter } = options;

      console.log(`[Admin Deletion] Using language_code: ${language_code}`);

      const ids = await this.chaptersToClear(bookName, chapter);
      if (ids?.length === 0) return { deletedCount: 0 };

      const result = await this.db
        .getOrCreateConnection()
        .transaction()
        .execute(async (trx) => {
          await oneChangeAtATime(trx, language_code);
          return trx
            .deleteFrom("explanations")
            .where("is_active", "=", false)
            .where("created_by_admin", "=", false)
            .where("language_code", "=", language_code)
            .$if(ids !== undefined, (query) =>
              query.where("chapter_id", "in", ids as number[]),
            )
            .executeTakeFirst();
        });
      const deleted =
        typeof result?.numDeletedRows === "bigint" ||
        typeof result?.numDeletedRows === "number"
          ? Number(result.numDeletedRows)
          : 0;
      console.log(
        `[Admin Deletion] Successfully deleted ${deleted} explanations.`,
      );
      return { deletedCount: deleted };
    } catch (error) {
      console.error(
        "[Admin Deletion] A critical error occurred during the deletion process:",
        safeDbError(error),
      );
      // Re-throw the error so the service layer can handle it, but now it's logged.
      throw error;
    }
  }

  private async chaptersToClear(bookName?: string, chapter?: number | "all") {
    if (!bookName) return undefined;
    const connection = this.db.getOrCreateConnection();
    const book = await connection
      .selectFrom("books")
      .where("name", "=", bookName)
      .select("book_id")
      .executeTakeFirst();
    if (!book) throw new NotFoundError(`Book ${bookName} not found`);

    const chapters = await connection
      .selectFrom("chapters")
      .where("book_id", "=", book.book_id)
      .$if(Boolean(chapter) && chapter !== "all", (query) =>
        query.where("chapter_number", "=", chapter as number),
      )
      .select("chapter_id")
      .execute();
    return chapters.map(({ chapter_id }) => chapter_id);
  }

  async setDefaultExplanationsAsActive(options: {
    language_code: string;
    chapterIds: number[];
  }) {
    const { language_code, chapterIds } = options;
    if (chapterIds.length === 0) {
      return { activatedCount: 0 };
    }

    return this.db
      .getOrCreateConnection()
      .transaction()
      .execute(async (trx) => {
        await oneChangeAtATime(trx, language_code);

        const explanationsToActivate = await trx
          .selectFrom("explanations")
          .select("explanation_id")
          .distinctOn(["chapter_id", "type"])
          .where("chapter_id", "in", chapterIds)
          .where("language_code", "=", language_code)
          .where("created_by_admin", "=", true)
          .orderBy("chapter_id")
          .orderBy("type")
          .orderBy("created_at", "desc")
          .execute();

        if (explanationsToActivate.length === 0) {
          return { activatedCount: 0 };
        }

        const idsToActivate = explanationsToActivate.map(
          (e) => e.explanation_id,
        );

        await trx
          .updateTable("explanations")
          .set({ is_active: false })
          .where("language_code", "=", language_code)
          .where("is_active", "=", true)
          .where(({ exists, selectFrom }) =>
            exists(
              selectFrom("explanations as next")
                .select("next.explanation_id")
                .whereRef("next.chapter_id", "=", "explanations.chapter_id")
                .whereRef("next.type", "=", "explanations.type")
                .where("next.explanation_id", "in", idsToActivate),
            ),
          )
          .execute();

        const result = await trx
          .updateTable("explanations")
          .set({ is_active: true })
          .where("explanation_id", "in", idsToActivate)
          .executeTakeFirst();
        await markTextsChanged(trx, language_code);

        return { activatedCount: Number(result.numUpdatedRows) };
      });
  }

  async setActiveExplanationsAsDefault(options: {
    language_code: string;
    chapterIds: number[];
  }) {
    const { language_code, chapterIds } = options;
    if (chapterIds.length === 0) {
      return { promotedCount: 0 };
    }

    return this.db
      .getOrCreateConnection()
      .transaction()
      .execute(async (trx) => {
        await oneChangeAtATime(trx, language_code);

        await trx
          .updateTable("explanations")
          .set({ created_by_admin: false })
          .where("chapter_id", "in", chapterIds)
          .where("language_code", "=", language_code)
          .where("created_by_admin", "=", true)
          .where(({ exists, selectFrom }) =>
            exists(
              selectFrom("explanations as shown")
                .select("shown.explanation_id")
                .whereRef("shown.chapter_id", "=", "explanations.chapter_id")
                .whereRef("shown.type", "=", "explanations.type")
                .where("shown.language_code", "=", language_code)
                .where("shown.is_active", "=", true),
            ),
          )
          .execute();

        const result = await trx
          .updateTable("explanations")
          .set({ created_by_admin: true })
          .where("chapter_id", "in", chapterIds)
          .where("language_code", "=", language_code)
          .where("is_active", "=", true)
          .executeTakeFirst();

        return { promotedCount: Number(result.numUpdatedRows) };
      });
  }

  async getExplanationsByFilter(options: {
    language_code: string;
    chapterIds: number[];
    limit: number;
    offset: number;
  }) {
    const { language_code, chapterIds, limit, offset } = options;
    if (chapterIds.length === 0) {
      return { explanations: [], total: 0 };
    }

    const query = this.db
      .getOrCreateConnection()
      .selectFrom("explanations")
      .where("chapter_id", "in", chapterIds)
      .where("language_code", "=", language_code);

    const explanations = await query
      .selectAll()
      .orderBy("explanation_id", "desc")
      .limit(limit)
      .offset(offset)
      .execute();

    const totalResult = await query
      .select((eb) => eb.fn.countAll().as("count"))
      .executeTakeFirst();

    return { explanations, total: Number(totalResult?.count) || 0 };
  }

  async setSpecificExplanationVersionAsActive(options: {
    language_code: string;
    chapterIds: number[];
    version: number;
  }) {
    const { language_code, chapterIds, version } = options;
    if (chapterIds.length === 0) {
      return { updatedCount: 0 };
    }

    return this.db
      .getOrCreateConnection()
      .transaction()
      .execute(async (trx) => {
        await oneChangeAtATime(trx, language_code);

        const lostToReaders = await trx
          .selectFrom("explanations as shown")
          .select("shown.explanation_id")
          .where("shown.chapter_id", "in", chapterIds)
          .where("shown.language_code", "=", language_code)
          .where("shown.is_active", "=", true)
          .where(({ exists, not, selectFrom }) =>
            not(
              exists(
                selectFrom("explanations as chosen")
                  .select("chosen.explanation_id")
                  .whereRef("chosen.chapter_id", "=", "shown.chapter_id")
                  .whereRef("chosen.type", "=", "shown.type")
                  .whereRef("chosen.language_code", "=", "shown.language_code")
                  .where("chosen.version", "=", version),
              ),
            ),
          )
          .limit(1)
          .executeTakeFirst();

        if (lostToReaders) {
          throw new ConflictError(
            `Not every explanation shown there has a version ${version}`,
          );
        }

        await trx
          .updateTable("explanations")
          .set({ is_active: false })
          .where("chapter_id", "in", chapterIds)
          .where("language_code", "=", language_code)
          .where("is_active", "=", true)
          .execute();

        const result = await trx
          .updateTable("explanations")
          .set({ is_active: true })
          .where("chapter_id", "in", chapterIds)
          .where("language_code", "=", language_code)
          .where("version", "=", version)
          .executeTakeFirst();
        await markTextsChanged(trx, language_code);

        return { updatedCount: Number(result.numUpdatedRows) };
      });
  }

  /**
   * Verse Highlight Methods
   */
  async getHighlights({
    user_id,
    chapter_id,
  }: {
    user_id: string;
    chapter_id?: number;
  }) {
    try {
      let query = this.db
        .getOrCreateConnection()
        .selectFrom("verse_highlights")
        .where("user_id", "=", user_id);

      if (chapter_id) {
        query = query.where("chapter_id", "=", chapter_id);
      }

      const highlights = await query
        .selectAll()
        .orderBy("start_verse", "asc")
        .execute();

      return { highlights };
    } catch (error) {
      console.error("Error fetching highlights:", safeDbError(error));
      throw new InternalServerError("Could not read the highlights");
    }
  }

  /**
   * Inserts a whole-verse highlight (or a malformed request with only one of
   * the two offsets, which the char-range constraint then refuses). Overlap
   * is the caller's business (see checkHighlightOverlap); char-precise
   * highlights go through addCharHighlight instead.
   */
  async addHighlight({
    user_id,
    chapter_id,
    book_id,
    chapter_number,
    start_verse,
    end_verse,
    color = "yellow" as HighlightColorEnum,
    start_char,
    end_char,
    selected_text,
  }: CreateHighlightDto) {
    try {
      const newHighlight: NewVerseHighlights = {
        user_id,
        chapter_id,
        book_id,
        chapter_number,
        start_verse,
        end_verse,
        color,
        start_char,
        end_char,
        selected_text,
      };

      const result = await this.db
        .getOrCreateConnection()
        .insertInto("verse_highlights")
        .values(newHighlight)
        .returningAll()
        .executeTakeFirst();

      return { highlight: result, success: true };
    } catch (error) {
      console.error("Error adding highlight:", safeDbError(error));
      return highlightWriteError(error);
    }
  }

  /**
   * Inserts a char-precise highlight, merging it with every char-precise
   * highlight of the same user and chapter it overlaps (shares at least one
   * character with; ranges that only touch are left alone). The overlapped
   * rows are deleted and one row covering their union is inserted with the
   * new color, in one transaction. Whole-verse highlights (NULL offsets) are
   * never merged: they layer under char-precise ones.
   *
   * `range` must already be normalised (normaliseCharRange).
   */
  async addCharHighlight({
    user_id,
    chapter_id,
    book_id,
    chapter_number,
    color = "yellow" as HighlightColorEnum,
    selected_text,
    range,
  }: Omit<
    CreateHighlightDto,
    "start_verse" | "end_verse" | "start_char" | "end_char"
  > & { range: CharRange }) {
    try {
      return await this.db
        .getOrCreateConnection()
        .transaction()
        .execute(async (trx) => {
          // One add at a time per user + chapter, so two concurrent adds of
          // overlapping ranges cannot both miss each other's row.
          await sql`SELECT pg_advisory_xact_lock(hashtext(${user_id}::text), ${chapter_id}::int)`.execute(
            trx,
          );

          const rows = await trx
            .selectFrom("verse_highlights")
            .selectAll()
            .where("user_id", "=", user_id)
            .where("chapter_id", "=", chapter_id)
            .where("start_char", "is not", null)
            .where("end_char", "is not", null)
            .orderBy("highlight_id")
            .execute();
          const overlapping = rows
            .map(asCharRange)
            .filter((row) => row !== null)
            .filter((row) => charRangesOverlap(range, row));
          const merged = unionOfCharRanges(range, ...overlapping);
          const merged_highlight_ids = overlapping.map((h) => h.highlight_id);

          if (merged_highlight_ids.length > 0) {
            await trx
              .deleteFrom("verse_highlights")
              .where("user_id", "=", user_id)
              .where("highlight_id", "in", merged_highlight_ids)
              .execute();
          }

          // The server does not know the verse text in the reader's version,
          // so a merged highlight keeps a selected_text only when the union
          // is exactly one of the ranges whose text it was given.
          const textSource = [
            { ...range, selected_text: selected_text ?? null },
            ...overlapping,
          ].find((r) => sameCharRange(r, merged));

          const highlight = await trx
            .insertInto("verse_highlights")
            .values({
              user_id,
              chapter_id,
              book_id,
              chapter_number,
              color,
              ...merged,
              selected_text: textSource?.selected_text ?? null,
            })
            .returningAll()
            .executeTakeFirstOrThrow();

          return { highlight, success: true as const, merged_highlight_ids };
        });
    } catch (error) {
      console.error("Error adding char-precise highlight:", safeDbError(error));
      return highlightWriteError(error);
    }
  }

  async updateHighlight({ highlight_id, user_id, color }: UpdateHighlightDto) {
    if (!isInt4Id(highlight_id))
      return { highlight: undefined, success: false };
    try {
      const result = await this.db
        .getOrCreateConnection()
        .updateTable("verse_highlights")
        .set({ color, updated_at: new Date() })
        .where("highlight_id", "=", highlight_id)
        .where("user_id", "=", user_id)
        .returningAll()
        .executeTakeFirst();

      return { highlight: result, success: !!result };
    } catch (error) {
      console.error("Error updating highlight:", safeDbError(error));
      throw new InternalServerError("Could not update the highlight");
    }
  }

  async removeHighlight({ highlight_id, user_id }: DeleteHighlightDto) {
    if (!isInt4Id(highlight_id)) return { success: false };
    try {
      const result = await this.db
        .getOrCreateConnection()
        .deleteFrom("verse_highlights")
        .where("highlight_id", "=", highlight_id)
        .where("user_id", "=", user_id)
        .executeTakeFirst();

      return { success: Number(result.numDeletedRows) > 0 };
    } catch (error) {
      console.error("Error removing highlight:", safeDbError(error));
      throw new InternalServerError("Could not remove the highlight");
    }
  }

  /**
   * Whole-verse overlap: any of the user's highlights in the chapter whose
   * verse range shares a verse with [start_verse, end_verse] (verse ranges
   * are inclusive, so sharing an end verse is an overlap). Only whole-verse
   * adds are checked this way; char-precise adds merge instead
   * (addCharHighlight).
   */
  async checkHighlightOverlap({
    user_id,
    chapter_id,
    start_verse,
    end_verse,
  }: {
    user_id: string;
    chapter_id: number;
    start_verse: number;
    end_verse: number;
  }) {
    try {
      const overlaps = await this.db
        .getOrCreateConnection()
        .selectFrom("verse_highlights")
        .where("user_id", "=", user_id)
        .where("chapter_id", "=", chapter_id)
        .where((eb) =>
          eb.or([
            // New highlight starts within existing highlight
            eb.and([
              eb("start_verse", "<=", start_verse),
              eb("end_verse", ">=", start_verse),
            ]),
            // New highlight ends within existing highlight
            eb.and([
              eb("start_verse", "<=", end_verse),
              eb("end_verse", ">=", end_verse),
            ]),
            // New highlight completely contains existing highlight
            eb.and([
              eb("start_verse", ">=", start_verse),
              eb("end_verse", "<=", end_verse),
            ]),
            // Existing highlight starts within new highlight
            eb.and([
              eb("start_verse", ">=", start_verse),
              eb("start_verse", "<=", end_verse),
            ]),
            // Existing highlight ends within new highlight
            eb.and([
              eb("end_verse", ">=", start_verse),
              eb("end_verse", "<=", end_verse),
            ]),
          ]),
        )
        .selectAll()
        .execute();
      return { overlaps, hasOverlap: overlaps.length > 0 };
    } catch (error) {
      console.error("Error checking highlight overlap:", safeDbError(error));
      return { overlaps: [], hasOverlap: false };
    }
  }

  /**
   * Notes
   */
  async getNotes({ user_id }: { user_id: string }) {
    try {
      const connection = this.db.getOrCreateConnection();

      // TODO: Remove 'as any' once notes table is added to database schema types
      const notes = await (connection as any)
        .selectFrom("notes as n")
        .innerJoin("chapters as c", "n.chapter_id", "c.chapter_id")
        .innerJoin("books as b", "c.book_id", "b.book_id")
        .leftJoin("verses as v", "n.verse_id", "v.verse_id")
        .where("n.user_id", "=", user_id)
        .select([
          "n.note_id",
          "n.content",
          "n.created_at",
          "n.updated_at",
          "c.chapter_number",
          "c.book_id",
          "b.name as book_name",
          "v.verse_number",
        ])
        .orderBy("n.created_at", "desc")
        .execute();

      return { notes };
    } catch (error) {
      console.error("ERROR in BibleRepository.getNotes:", safeDbError(error));
      throw error;
    }
  }

  /**
   * A verse row of this chapter with this number, for a note's `verse_id`.
   *
   * Verses are stored once per Bible version; any of them will do, since a note reads its verse
   * back as `verse_number` through this same join. Null when the chapter has no such verse.
   */
  async getVerseIdByNumber({
    chapter_id,
    verse_number,
  }: {
    chapter_id: number;
    verse_number: number;
  }): Promise<number | null> {
    const connection = this.db.getOrCreateConnection();
    const verse = await connection
      .selectFrom("verses")
      .select("verse_id")
      .where("chapter_id", "=", chapter_id as any)
      .where("verse_number", "=", verse_number)
      .orderBy("verse_id")
      .limit(1)
      .executeTakeFirst();
    return verse ? Number(verse.verse_id) : null;
  }

  async addNote(noteData: {
    user_id: string;
    chapter_id: number;
    verse_id?: number;
    content: string;
  }) {
    try {
      const connection = this.db.getOrCreateConnection();
      const now = new Date().toISOString();

      // TODO: Remove 'as any' once notes table is added to database schema types
      const result = await (connection as any)
        .insertInto("notes")
        .values({
          user_id: noteData.user_id,
          chapter_id: noteData.chapter_id,
          verse_id: noteData.verse_id || null,
          content: noteData.content,
          created_at: now,
          updated_at: now,
        })
        .returning([
          "note_id",
          "user_id",
          "chapter_id",
          "verse_id",
          "content",
          "created_at",
          "updated_at",
        ])
        .executeTakeFirstOrThrow();

      return { note: result };
    } catch (error) {
      console.error("ERROR in BibleRepository.addNote:", safeDbError(error));
      throw error;
    }
  }

  async updateNote(noteId: string, content: string, userId: string) {
    try {
      const connection = this.db.getOrCreateConnection();
      const now = new Date().toISOString();

      // TODO: Remove 'as any' once notes table is added to database schema types
      const result = await (connection as any)
        .updateTable("notes")
        .set({ content, updated_at: now })
        .where("note_id", "=", noteId)
        .where("user_id", "=", userId)
        .executeTakeFirst();

      const success = Number(result.numUpdatedRows) > 0;
      return { success };
    } catch (error) {
      console.error("ERROR in BibleRepository.updateNote:", safeDbError(error));
      throw error;
    }
  }

  async deleteNote(noteId: string, userId: string) {
    try {
      const connection = this.db.getOrCreateConnection();

      // TODO: Remove 'as any' once notes table is added to database schema types
      const result = await (connection as any)
        .deleteFrom("notes")
        .where("note_id", "=", noteId)
        .where("user_id", "=", userId)
        .executeTakeFirst();

      const success = Number(result.numDeletedRows) > 0;
      return { success };
    } catch (error) {
      console.error("ERROR in BibleRepository.deleteNote:", safeDbError(error));
      throw error;
    }
  }

  async getBookIntroduction(book_id: number, languageCode = "en") {
    try {
      const connection = this.db.getOrCreateConnection();

      const result = await connection
        .selectFrom("book_introductions")
        .selectAll()
        .where("book_id", "=", book_id)
        .where("language_code", "=", languageCode)
        .where("is_active", "=", true)
        .orderBy("version", "desc")
        .executeTakeFirst();

      return result || null;
    } catch (error) {
      console.error(
        "ERROR in BibleRepository.getBookIntroduction:",
        safeDbError(error),
      );
      throw error;
    }
  }

  async getUserViewedIntroduction(userId: string, bookId: number) {
    try {
      const connection = this.db.getOrCreateConnection();

      const result = await connection
        .selectFrom("user_viewed_book_introductions")
        .selectAll()
        .where("user_id", "=", userId)
        .where("book_id", "=", bookId)
        .executeTakeFirst();

      return result || null;
    } catch (error) {
      console.error(
        "ERROR in BibleRepository.getUserViewedIntroduction:",
        safeDbError(error),
      );
      throw error;
    }
  }

  async markIntroductionAsViewed(userId: string, bookId: number) {
    try {
      const connection = this.db.getOrCreateConnection();

      await connection
        .insertInto("user_viewed_book_introductions")
        .values({
          user_id: userId,
          book_id: bookId,
          viewed_at: new Date().toISOString(),
        })
        .onConflict((oc) =>
          oc.columns(["user_id", "book_id"]).doUpdateSet({
            viewed_at: new Date().toISOString(),
          }),
        )
        .execute();

      return { success: true };
    } catch (error) {
      console.error(
        "ERROR in BibleRepository.markIntroductionAsViewed:",
        safeDbError(error),
      );
      throw error;
    }
  }

  /**
   * Fetch the inductive study for a chapter in the requested language.
   *
   * English (en-US) is the baseline stored on `studies`. Non-English content
   * lives in `study_translations`; when a requested language has no active
   * translation we fall back to the English baseline — same convention as
   * topics/lemmas (feat-i18n / br-i18n-002). Returns null when the chapter
   * has no study at all.
   */
  async getStudy({
    book_id,
    chapter,
    language_code,
  }: {
    book_id: number;
    chapter: number;
    language_code?: string;
  }): Promise<{
    book_id: number;
    chapter: number;
    language_code: string;
    content: unknown;
  } | null> {
    const connection = this.db.getOrCreateConnection();

    const study = await connection
      .selectFrom("studies")
      .select(["study_id", "content"])
      .where("book_id", "=", book_id)
      .where("chapter", "=", chapter)
      .executeTakeFirst();

    if (!study) return null;

    const requested = (language_code ?? "en-US").trim().toLowerCase();
    const isEnglish =
      !requested || requested === "en" || requested.startsWith("en-");

    if (!isEnglish) {
      // Match by language FAMILY, not exact code: web sends the base ISO code
      // (`ro`, `es` — usePreferredLanguage collapses `ro-RO`→`ro`) while mobile
      // and the translate batch use full BCP-47 (`ro-RO`). Prefer an exact
      // (case-insensitive) match, then fall back to the same base-ISO family,
      // mirroring the explanation repo's normalize+base logic. Falls through to
      // the English baseline when neither matches.
      const requestedBase = requested.split("-")[0];
      const translations = await connection
        .selectFrom("study_translations")
        .select(["language_code", "translated_content"])
        .where("study_id", "=", study.study_id)
        .where("is_active", "=", true)
        .execute();

      const match =
        translations.find((t) => t.language_code.toLowerCase() === requested) ??
        translations.find(
          (t) => t.language_code.toLowerCase().split("-")[0] === requestedBase,
        );

      if (match) {
        return {
          book_id,
          chapter,
          language_code: match.language_code,
          content: match.translated_content,
        };
      }
      // No translation for this language family → fall through to English.
    }

    return {
      book_id,
      chapter,
      language_code: "en-US",
      content: study.content,
    };
  }

  /**
   * UI chrome labels for the inductive-study renderer, in the requested
   * language. Returns null for English / unknown languages so the client
   * uses its bundled `getStudyLabels` fallback. Matches by language FAMILY
   * (exact code first, then base ISO) exactly like `getStudy` — web sends the
   * base ISO (`ro`) while mobile sends full BCP-47 (`ro-RO`).
   */
  async getStudyLabels({
    language_code,
  }: {
    language_code?: string;
  }): Promise<{ language_code: string; labels: unknown } | null> {
    const requested = (language_code ?? "").trim().toLowerCase();
    const isEnglish =
      !requested || requested === "en" || requested.startsWith("en-");
    if (isEnglish) return null;

    const connection = this.db.getOrCreateConnection();
    const rows = await connection
      .selectFrom("study_labels")
      .select(["language_code", "labels"])
      .where("is_active", "=", true)
      .execute();

    const requestedBase = requested.split("-")[0];
    const match =
      rows.find((r) => r.language_code.toLowerCase() === requested) ??
      rows.find(
        (r) => r.language_code.toLowerCase().split("-")[0] === requestedBase,
      );

    return match
      ? { language_code: match.language_code, labels: match.labels }
      : null;
  }
}
