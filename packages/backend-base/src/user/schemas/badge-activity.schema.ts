import { t } from "elysia";

export const BIBLE_CHAPTERS = 1189;
export const WORDS_PER_REQUEST = 1000;

const ChapterSchema = t.Object({
  book_id: t.Integer({
    description: "Book id, 1 (Genesis) to 66 (Revelation)",
  }),
  chapter_number: t.Integer(),
});

const Chapters = (description: string) =>
  t.Array(ChapterSchema, { maxItems: BIBLE_CHAPTERS, description });

const Words = t.Array(t.String({ maxLength: 16 }), {
  maxItems: WORDS_PER_REQUEST,
  description:
    "Strong's numbers whose definition was opened, e.g. G26, g0026 or H430",
});

export const RecordBadgeActivitySchema = t.Object({
  chapters_read: t.Optional(Chapters("Chapters read to the end")),
  chapters_heard: t.Optional(Chapters("Bible chapters listened to the end")),
  words_looked_up: t.Optional(Words),
});

export const BadgeActivitySchema = t.Object({
  chapters_read: t.Array(ChapterSchema),
  chapters_heard: t.Array(ChapterSchema),
  words_looked_up: t.Array(t.String(), {
    description: "Strong's numbers, 4-digit zero-padded (G0026)",
  }),
});

export const RecordBadgeActivityResponseSchema = t.Object({
  chapters_read: t.Integer({ description: "Chapters the account has read" }),
  chapters_heard: t.Integer({ description: "Chapters the account has heard" }),
  words_looked_up: t.Integer({
    description: "Words the account has looked up",
  }),
  rejected: t.Object(
    {
      chapters_read: t.Array(ChapterSchema),
      chapters_heard: t.Array(ChapterSchema),
      words_looked_up: t.Array(t.String()),
    },
    {
      description:
        "Items not counted: no such Bible chapter, or not a Strong's number",
    },
  ),
});
