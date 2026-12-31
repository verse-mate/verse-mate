import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { db } from "database";
import { BibleRepository } from "../bible/repository/bible.repository";
import { parseAndInjectVerses, quotesMoreThanABook } from "./verse-parser";

const VERSION = "NASB1995";

async function versesOf(
  book: string,
  chapter: number,
  first: number,
  last: number,
): Promise<string[]> {
  const rows = await db
    .getOrCreateConnection()
    .selectFrom("verses")
    .innerJoin("chapters", "chapters.chapter_id", "verses.chapter_id")
    .innerJoin("books", "books.book_id", "chapters.book_id")
    .innerJoin("bible_versions", "bible_versions.id", "verses.version_id")
    .where("bible_versions.version_key", "=", VERSION)
    .where("books.name", "=", book)
    .where("chapters.chapter_number", "=", chapter)
    .where("verses.verse_number", ">=", first)
    .where("verses.verse_number", "<=", last)
    .orderBy("verses.verse_number")
    .select("verses.text")
    .execute();
  expect(rows).toHaveLength(last - first + 1);
  return rows.map((row) => row.text);
}

describe("parseAndInjectVerses", () => {
  const lookup = spyOn(BibleRepository.prototype, "getVerseRanges");
  let genesis: string[];
  let john: string[];

  beforeAll(async () => {
    genesis = await versesOf("Genesis", 1, 1, 3);
    john = await versesOf("John", 3, 16, 16);
  });

  afterAll(() => {
    lookup.mockRestore();
    db.closeConnection();
  });

  it("fills every quote, repeated or not, with one lookup", async () => {
    lookup.mockClear();
    const text = await parseAndInjectVerses(
      "a {verse:Genesis 1:1} b {verse:John 3:16} c { verse:Genesis 1:1 }",
      VERSION,
      db,
      { includeVerseNumbers: false },
    );
    expect(text).toBe(`a ${genesis[0]} b ${john[0]} c ${genesis[0]}`);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("joins a range in verse order, numbered unless told otherwise", async () => {
    expect(
      await parseAndInjectVerses("{verse:Genesis 1:1-3}", VERSION, db),
    ).toBe(genesis.map((verse, i) => `${i + 1}\n${verse}`).join("\n"));
  });

  it("names the reference after the quote and under its section", async () => {
    expect(
      await parseAndInjectVerses(
        "## Part\n{verse:Genesis 1:1-2}",
        VERSION,
        db,
        { includeReference: true, includeVerseNumbers: false },
      ),
    ).toBe(
      `## Part\n(Genesis 1:1-2)\n\n${genesis[0]}\n${genesis[1]} (Genesis 1:1-2)`,
    );
  });

  it("leaves a quote of a verse that does not exist as it was", async () => {
    expect(
      await parseAndInjectVerses(
        "{verse:Genesis 1:999} {verse:John 3:16}",
        VERSION,
        db,
        { includeVerseNumbers: false },
      ),
    ).toBe(`{verse:Genesis 1:999} ${john[0]}`);
  });

  it("asks for a chapter once however many quotes and however far a range goes", async () => {
    lookup.mockClear();
    const text = await parseAndInjectVerses(
      "{verse:John 3:36-99999999999} {verse:John 3:16} {verse:John 3:2-1} {verse:John 99999999999:1}",
      VERSION,
      db,
      { includeVerseNumbers: false },
    );
    const [last] = await versesOf("John", 3, 36, 36);
    expect(text).toBe(
      `${last} ${john[0]} {verse:John 3:2-1} {verse:John 99999999999:1}`,
    );
    expect(lookup.mock.calls.map(([ranges]) => ranges)).toEqual([
      [{ bookName: "John", chapterNumber: 3, startVerse: 2, endVerse: 176 }],
    ]);
  });

  it.each(["Song of Solomon", "Song of Songs"])(
    "finds the book under the name %s",
    async (name) => {
      const [first] = await versesOf("Song of Solomon", 1, 1, 1);
      expect(
        await parseAndInjectVerses(`{verse:${name} 1:1}`, VERSION, db, {
          includeVerseNumbers: false,
        }),
      ).toBe(first);
    },
  );
});

describe("quotesMoreThanABook", () => {
  it.each([
    ["{chapter:Psalms 1-150}", false],
    ["{chapter:Psalms 1-99999999999}", false],
    ["{verse:Psalms 119:1-176}".repeat(150), false],
    ["{chapter:Psalms 1-150} {verse:John 3:16}", true],
    ["{chapter:Psalms 1-150}{chapter:Psalms 1-149}", true],
    ["{verse:Psalms 119:1-176}".repeat(151), true],
    ["{chapter:Genesis 50-1} {chapter:Psalms 1-150}", false],
  ])("%p", (text, expected) => {
    expect(quotesMoreThanABook(text)).toBe(expected);
  });
});
