import { t } from "elysia";

/** Most verses sent in one sync request. A device sends only what changed. */
export const VERSES_PER_REQUEST = 200;
/** Most live verses one account can hold. */
export const VERSES_PER_ACCOUNT = 1000;
/** Above any verse number in the Bible (Psalm 119 has 176). */
const MAX_VERSE = 200;

const Counts = (description: string) =>
  t.Object(
    {
      blanks: t.Integer({ minimum: 0, maximum: 100000 }),
      rebuild: t.Integer({ minimum: 0, maximum: 100000 }),
      letters: t.Integer({ minimum: 0, maximum: 100000 }),
      write: t.Integer({ minimum: 0, maximum: 100000 }),
    },
    { description },
  );

const Timestamp = (description: string) =>
  t.String({ format: "date-time", description });

const Fields = {
  id: t.String({
    minLength: 1,
    maxLength: 64,
    pattern: "^[A-Za-z0-9_-]+$",
    description: "Made on the device that added the verse",
  }),
  version_key: t.String({
    minLength: 1,
    maxLength: 32,
    description: "The Bible version the verse is learned in, e.g. NASB1995",
  }),
  book_id: t.Integer({ description: "1 (Genesis) to 66 (Revelation)" }),
  chapter_number: t.Integer(),
  verse_start: t.Integer({ minimum: 1, maximum: MAX_VERSE }),
  verse_end: t.Integer({
    minimum: 1,
    maximum: MAX_VERSE,
    description: "The last verse; a passage is at most 3 verses",
  }),
  main_start: t.Optional(
    t.Union([t.Integer({ minimum: 1, maximum: MAX_VERSE }), t.Null()], {
      description:
        "The first verse the card began with; verses outside main_start..main_end were added to it later. Null on cards saved before this was kept",
    }),
  ),
  main_end: t.Optional(
    t.Union([t.Integer({ minimum: 1, maximum: MAX_VERSE }), t.Null()], {
      description: "The last verse the card began with",
    }),
  ),
  step: t.Integer({
    minimum: 0,
    maximum: 4,
    description: "Steps done: 0 is new, 4 is memorized",
  }),
  right: Counts("Times each step was got right"),
  misses: Counts("Tries in a row that did not pass, per step"),
  memorized_at: t.Union([Timestamp("When it was first memorized"), t.Null()]),
  refresh_stage: t.Integer({ minimum: 0, maximum: 4 }),
  next_refresh: t.Union([
    t.String({
      pattern: "^\\d{4}-\\d{2}-\\d{2}$",
      description: "The reader's calendar day of the next refresh",
    }),
    t.Null(),
  ]),
  created_at: Timestamp("When it was added, by the device's clock"),
  updated_at: Timestamp(
    "When it last changed, by the device's clock; the newer change wins",
  ),
  deleted_at: t.Union([
    Timestamp("When it was removed; the entry stays so other devices drop it"),
    t.Null(),
  ]),
};

export const MemorizeVerseSchema = t.Object(Fields);

export const MemorizeListSchema = t.Object({
  verses: t.Array(MemorizeVerseSchema, {
    description:
      "Every verse on the account's list, with removed ones (deleted_at set) from the last 180 days",
  }),
});

export const SyncMemorizeSchema = t.Object({
  device_time: Timestamp(
    "The device's clock when it sent this; the server moves the request's times by the difference to its own clock",
  ),
  verses: t.Array(MemorizeVerseSchema, { maxItems: VERSES_PER_REQUEST }),
});

export const SyncMemorizeResponseSchema = t.Object({
  verses: MemorizeListSchema.properties.verses,
  renamed: t.Array(t.Object({ from: t.String(), to: t.String() }), {
    description:
      "Verses the account already had under another id (added on two devices): the device should use the `to` id from now on",
  }),
  rejected: t.Array(t.Object({ id: t.String(), reason: t.String() }), {
    description:
      "Verses not saved: no such verse or Bible version, a date that does not exist, or the list is full. The rest of the request is saved",
  }),
});
