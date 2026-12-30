import { t } from "elysia";
import { MAX_QUERY_LENGTH } from "./search-query";

export const BibleSearchQuerySchema = t.Object({
  q: t.String({ maxLength: MAX_QUERY_LENGTH }),
  /** Version key, e.g. NASB1995 (default). Same name as the chapter route. */
  bible_version: t.Optional(t.String({ maxLength: 20 })),
  testament: t.Optional(t.Union([t.Literal("OT"), t.Literal("NT")])),
  book: t.Optional(t.Numeric({ minimum: 1, maximum: 66 })),
  cursor: t.Optional(t.String({ maxLength: 10 })),
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 50 })),
});

export const BibleSearchResponseSchema = t.Object({
  results: t.Array(
    t.Object({
      match: t.Union([t.Literal("exact"), t.Literal("words")]),
      bookId: t.Number(),
      bookName: t.String(),
      chapter: t.Number(),
      verse: t.Number(),
      text: t.String(),
      highlights: t.Array(t.Tuple([t.Number(), t.Number()])),
    }),
  ),
  nextCursor: t.Union([t.String(), t.Null()]),
  totals: t.Union([
    t.Object({ exact: t.Number(), words: t.Number() }),
    t.Null(),
  ]),
  books: t.Union([
    t.Array(
      t.Object({
        bookId: t.Number(),
        name: t.String(),
        testament: t.Union([t.Literal("OT"), t.Literal("NT")]),
        count: t.Number(),
      }),
    ),
    t.Null(),
  ]),
});

export const OriginalWordsQuerySchema = t.Object({
  q: t.String({
    minLength: 1,
    maxLength: 40,
    description:
      'A Greek or Hebrew word as spelled in English letters ("agape", "chesed", "elohim") or a Strong\'s number ("G26", "H1254")',
  }),
});

export const OriginalWordsResponseSchema = t.Object({
  words: t.Array(
    t.Object({
      strongs: t.String({ description: "Strong's number, e.g. G0026" }),
      lemma: t.String({ description: "The word in Greek or Hebrew" }),
      translit: t.Union([t.String(), t.Null()]),
      gloss: t.Union([t.String(), t.Null()], {
        description: "A short English meaning, where the lexicon has one",
      }),
      kjvWords: t.Array(t.String(), {
        description:
          "The English the KJV translates it with, most frequent first, up to 4 (agapē: love, charity)",
      }),
      language: t.Union([t.Literal("greek"), t.Literal("hebrew")]),
      verseCount: t.Number({ description: "How many verses use it" }),
    }),
    {
      description:
        "Best first: the Strong's number asked for, words spelled so, then words that start so; at most 5, only words some verse uses",
    },
  ),
});

export const OriginalWordVersesQuerySchema = t.Object({
  /** Version key, e.g. NASB1995 (default). Same name as the search route. */
  bible_version: t.Optional(t.String({ maxLength: 20 })),
  cursor: t.Optional(
    t.String({
      maxLength: 10,
      description: "The previous page's nextCursor",
    }),
  ),
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 50 })),
});

export const OriginalWordVersesResponseSchema = t.Object({
  strongs: t.String(),
  total: t.Number({ description: "Every verse that uses the word" }),
  results: t.Array(
    t.Object({
      bookId: t.Number(),
      bookName: t.String(),
      chapter: t.Number(),
      verse: t.Number(),
      text: t.Union([t.String(), t.Null()], {
        description:
          "The verse in the version asked for; null if it has no such verse",
      }),
    }),
  ),
  nextCursor: t.Union([t.String(), t.Null()]),
});
