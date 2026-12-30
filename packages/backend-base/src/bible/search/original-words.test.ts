import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Elysia } from "elysia";

import Backend from "../bible.plugin";
import { looseKey, strongsOf, wordKey } from "./original-words";

/**
 * Runs against the migrated test database: original_word_verses holds the KJV's Strong's numbers
 * (the migration loads them), verses holds NASB1995 (`bun db:seed`). The lexicon rows are this
 * test's own.
 */
const LEMMAS = [
  {
    strongs: "G0026",
    lemma: "ἀγάπη",
    translit: "agapē",
    basic_gloss: "love",
    nt_frequency: 116,
  },
  {
    strongs: "G0025",
    lemma: "ἀγαπάω",
    translit: "agapaō",
    basic_gloss: null,
    nt_frequency: 141,
  },
  {
    strongs: "G0027",
    lemma: "ἀγαπητός",
    translit: "agapētos",
    basic_gloss: null,
    nt_frequency: 61,
  },
  {
    strongs: "H2617",
    lemma: "חֶסֶד",
    translit: "che.sed",
    basic_gloss: null,
    ot_frequency: 248,
  },
  {
    strongs: "G1577",
    lemma: "ἐκκλησία",
    translit: "ekklēsia",
    basic_gloss: null,
    nt_frequency: 114,
  },
  {
    strongs: "H0430",
    lemma: "אֱלֹהִים",
    translit: "e.lo.him",
    basic_gloss: null,
    ot_frequency: 2600,
  },
];

describe("search by a Greek or Hebrew word", () => {
  const plugin = new Elysia().use(Backend);
  const conn = () => Backend.store.db.getOrCreateConnection();
  const get = async (path: string) => {
    const response = await plugin.handle(
      new Request(`http://localhost${path}`),
    );
    return { status: response.status, body: await response.json() };
  };

  beforeAll(async () => {
    for (const row of LEMMAS) {
      await conn()
        .insertInto("lemmas")
        .values({
          loaded: false,
          pronunciation: null,
          ot_frequency: null,
          nt_frequency: null,
          ...row,
        })
        .onConflict((oc) => oc.column("strongs").doNothing())
        .execute();
    }
  });

  afterAll(async () => {
    await conn()
      .deleteFrom("lemmas")
      .where(
        "strongs",
        "in",
        LEMMAS.map((l) => l.strongs),
      )
      .execute();
    Backend.store.db.closeConnection();
    Backend.store.cache.disconnect();
  });

  it("spells a transliteration the way people type it", () => {
    expect(wordKey("agapē")).toBe("agape");
    expect(wordKey("e.lo.him")).toBe("elohim");
    expect(looseKey(wordKey("che.sed"))).toBe(looseKey("hesed"));
    expect(looseKey(wordKey("ekklēsia"))).toBe(looseKey("ecclesia"));
    expect(strongsOf("g26")).toBe("G0026");
    expect(strongsOf("H01254")).toBe("H1254");
    expect(strongsOf("agape")).toBeNull();
  });

  it("finds agape: the word spelled so first, then words that start so", async () => {
    const { status, body } = await get("/bible/search/original-words?q=agape");
    expect(status).toBe(200);
    expect(body.words[0]).toEqual({
      strongs: "G0026",
      lemma: "ἀγάπη",
      translit: "agapē",
      gloss: "love",
      kjvWords: ["love", "charity"],
      language: "greek",
      verseCount: 106,
    });
    // agapētos starts with "agape"; agapaō does not
    expect(body.words.map((w: { strongs: string }) => w.strongs)).toEqual([
      "G0026",
      "G0027",
    ]);
  });

  it("finds other spellings, Hebrew words and Strong's numbers", async () => {
    const first = async (q: string) =>
      (await get(`/bible/search/original-words?q=${encodeURIComponent(q)}`))
        .body.words[0]?.strongs;
    expect(await first("hesed")).toBe("H2617");
    expect(await first("chesed")).toBe("H2617");
    expect(await first("ecclesia")).toBe("G1577");
    expect(await first("Elohim")).toBe("H0430");
    expect(await first("G25")).toBe("G0025");
    expect(await first("grace and peace")).toBeUndefined();
  });

  it("lists a word's verses in Bible order with the reader's text, a page at a time", async () => {
    const page1 = await get("/bible/search/original-words/G26?limit=50");
    expect(page1.status).toBe(200);
    expect(page1.body.strongs).toBe("G0026");
    expect(page1.body.total).toBe(106);
    expect(page1.body.results).toHaveLength(50);
    // Matthew 24:12, "the love of many will grow cold"
    expect(page1.body.results[0]).toMatchObject({
      bookId: 40,
      bookName: "Matthew",
      chapter: 24,
      verse: 12,
    });
    expect(page1.body.results[0].text).toContain("love");
    // the 50th verse, Philippians 1:9
    expect(page1.body.nextCursor).toBe("50.1.9");

    const seen = [...page1.body.results];
    let cursor = page1.body.nextCursor;
    while (cursor) {
      const next = await get(
        `/bible/search/original-words/G26?limit=50&cursor=${cursor}`,
      );
      seen.push(...next.body.results);
      cursor = next.body.nextCursor;
    }
    expect(seen).toHaveLength(106);
    const refs = seen.map((r) => [r.bookId, r.chapter, r.verse]);
    expect(refs).toEqual(
      [...refs].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]),
    );
    // 1 Corinthians 13:4 is one of them
    expect(
      seen.some((r) => r.bookId === 46 && r.chapter === 13 && r.verse === 4),
    ).toBe(true);
  });

  it("answers 404 for what isn't a Strong's number or a version", async () => {
    expect((await get("/bible/search/original-words/agape")).status).toBe(404);
    expect(
      (await get("/bible/search/original-words/G26?bible_version=NOPE")).status,
    ).toBe(404);
  });
});
