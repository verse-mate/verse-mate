import { describe, expect, it } from "bun:test";
import {
  BYLINE_CHUNK_SIZE,
  BYLINE_CHUNK_THRESHOLD,
  type BylineVerse,
  VERSE_SUMMARY_MAX_CHARS,
  countSentences,
  extractVerseSummary,
  findVersesMissingSummary,
  findVersesWithShortSummary,
  generateBylineWithSummaryMinimum,
  generateChunkedByline,
  generateChunkedBylineParallel,
  shouldUseBylineChunking,
  splitBylineForTranslation,
  stitchBylineChunks,
  toBylineVerses,
} from "./byline-chunking";

// --- toBylineVerses ---

describe("toBylineVerses", () => {
  it("accepts verse_number (DB row format)", () => {
    const result = toBylineVerses([
      { verse_number: 2, text: "b" },
      { verse_number: 1, text: "a" },
    ]);
    expect(result).toEqual([
      { verseNumber: 1, text: "a" },
      { verseNumber: 2, text: "b" },
    ]);
  });

  it("accepts verseNumber (camelCase format)", () => {
    const result = toBylineVerses([
      { verseNumber: 3, text: "c" },
      { verseNumber: 1, text: "a" },
    ]);
    expect(result).toEqual([
      { verseNumber: 1, text: "a" },
      { verseNumber: 3, text: "c" },
    ]);
  });

  it("accepts verseId (parseBibleData format)", () => {
    const result = toBylineVerses([
      { verseId: 5, text: "e" },
      { verseId: 2, text: "b" },
    ]);
    expect(result).toEqual([
      { verseNumber: 2, text: "b" },
      { verseNumber: 5, text: "e" },
    ]);
  });

  it("prefers verse_number > verseNumber > verseId", () => {
    const result = toBylineVerses([
      { verse_number: 10, verseNumber: 20, verseId: 30, text: "x" },
    ]);
    expect(result[0].verseNumber).toBe(10);

    const result2 = toBylineVerses([
      { verseNumber: 20, verseId: 30, text: "x" },
    ]);
    expect(result2[0].verseNumber).toBe(20);
  });

  it("filters out zero and negative verse numbers", () => {
    const result = toBylineVerses([
      { verse_number: 0, text: "zero" },
      { verse_number: -1, text: "neg" },
      { verse_number: 1, text: "ok" },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].text).toBe("ok");
  });

  it("filters out undefined/NaN verse numbers", () => {
    const result = toBylineVerses([
      { text: "no number" },
      { verse_number: Number.NaN, text: "nan" },
      { verseNumber: 1, text: "ok" },
    ]);
    expect(result).toHaveLength(1);
  });

  it("returns sorted output", () => {
    const result = toBylineVerses([
      { verseId: 3, text: "c" },
      { verseId: 1, text: "a" },
      { verseId: 2, text: "b" },
    ]);
    expect(result.map((v) => v.verseNumber)).toEqual([1, 2, 3]);
  });

  it("handles empty array", () => {
    expect(toBylineVerses([])).toEqual([]);
  });
});

// --- shouldUseBylineChunking ---

describe("shouldUseBylineChunking", () => {
  it("returns true for byline with verses above threshold", () => {
    expect(shouldUseBylineChunking("byline", BYLINE_CHUNK_THRESHOLD + 1)).toBe(
      true,
    );
  });

  it("returns false for byline at threshold", () => {
    expect(shouldUseBylineChunking("byline", BYLINE_CHUNK_THRESHOLD)).toBe(
      false,
    );
  });

  it("returns false for byline below threshold", () => {
    expect(shouldUseBylineChunking("byline", 10)).toBe(false);
  });

  it("returns false for non-byline types regardless of count", () => {
    expect(shouldUseBylineChunking("summary", 200)).toBe(false);
    expect(shouldUseBylineChunking("detailed", 200)).toBe(false);
  });
});

// --- generateChunkedByline ---

function makeVerses(count: number, startAt = 1): BylineVerse[] {
  return Array.from({ length: count }, (_, i) => ({
    verseNumber: startAt + i,
    text: `Verse text for ${startAt + i}.`,
  }));
}

function mockGenerator(bookName: string, chapterNumber: number) {
  return async ({
    startVerse,
    endVerse,
  }: { startVerse: number; endVerse: number }) => {
    const lines: string[] = [];
    for (let v = startVerse; v <= endVerse; v++) {
      lines.push(
        `## ${bookName} ${chapterNumber}:${v}\n> Verse ${v} text.\nExplanation for verse ${v}. It has a second sentence. And a third one.`,
      );
    }
    return lines.join("\n\n");
  };
}

describe("generateChunkedByline", () => {
  it("generates single chunk for small chapter", async () => {
    const verses = makeVerses(10);
    const result = await generateChunkedByline({
      verses,
      bookName: "Genesis",
      chapterNumber: 1,
      bylineTemplate: "test template",
      chunkSize: 40,
      generateChunk: mockGenerator("Genesis", 1),
    });

    expect(result).toContain("Genesis 1:1");
    expect(result).toContain("Genesis 1:10");
    expect(result).not.toContain("---");
  });

  it("splits into correct number of chunks", async () => {
    const verses = makeVerses(100);
    const chunks: number[] = [];

    const result = await generateChunkedByline({
      verses,
      bookName: "Psalms",
      chapterNumber: 119,
      bylineTemplate: "test template",
      chunkSize: 40,
      generateChunk: async ({ startVerse, endVerse }) => {
        chunks.push(startVerse);
        return await mockGenerator("Psalms", 119)({ startVerse, endVerse });
      },
    });

    // 100 verses / 40 chunk size = 3 chunks (1-40, 41-80, 81-100)
    expect(chunks).toEqual([1, 41, 81]);

    // All 3 chunks should be present in the result
    expect(result).toContain("119:1");
    expect(result).toContain("119:100");
  });

  it("handles Psalms 119 size (176 verses)", async () => {
    const verses = makeVerses(176);
    const chunkRanges: Array<[number, number]> = [];

    const result = await generateChunkedByline({
      verses,
      bookName: "Psalms",
      chapterNumber: 119,
      bylineTemplate: "test template",
      chunkSize: BYLINE_CHUNK_SIZE,
      generateChunk: async ({ startVerse, endVerse }) => {
        chunkRanges.push([startVerse, endVerse]);
        return await mockGenerator("Psalms", 119)({ startVerse, endVerse });
      },
    });

    // 176 / 40 = 4.4 → 5 chunks
    expect(chunkRanges).toEqual([
      [1, 40],
      [41, 80],
      [81, 120],
      [121, 160],
      [161, 176],
    ]);

    // Verify first and last verse are mentioned
    expect(result).toContain("119:1");
    expect(result).toContain("119:176");
  });

  it("handles non-contiguous verse numbers", async () => {
    // Simulate a chapter where verse 5 is missing
    const verses: BylineVerse[] = [
      { verseNumber: 1, text: "One" },
      { verseNumber: 2, text: "Two" },
      { verseNumber: 3, text: "Three" },
      { verseNumber: 4, text: "Four" },
      // verse 5 missing
      { verseNumber: 6, text: "Six" },
      { verseNumber: 7, text: "Seven" },
    ];

    const result = await generateChunkedByline({
      verses,
      bookName: "TestBook",
      chapterNumber: 1,
      bylineTemplate: "test template",
      chunkSize: 40,
      generateChunk: mockGenerator("TestBook", 1),
    });

    expect(result).toContain("1:1");
    expect(result).toContain("1:7");
  });

  it("throws on empty verses", async () => {
    await expect(
      generateChunkedByline({
        verses: [],
        bookName: "Genesis",
        chapterNumber: 1,
        bylineTemplate: "test template",
        generateChunk: async () => "",
      }),
    ).rejects.toThrow("Cannot chunk byline generation without verses");
  });

  it("retries on invalid coverage and succeeds", async () => {
    let callCount = 0;
    const verses = makeVerses(10);

    const result = await generateChunkedByline({
      verses,
      bookName: "Genesis",
      chapterNumber: 1,
      bylineTemplate: "test template",
      maxRetries: 1,
      generateChunk: async ({ startVerse, endVerse }) => {
        callCount++;
        if (callCount === 1) {
          // First attempt: missing start verse
          return "## Genesis 1:5\nSome text\n## Genesis 1:10\nMore text";
        }
        // Retry: valid output
        return await mockGenerator("Test", 1)({ startVerse, endVerse });
      },
    });

    expect(callCount).toBe(2);
    expect(result).toContain("1:1");
  });

  it("throws after exhausting retries", async () => {
    const verses = makeVerses(10);

    await expect(
      generateChunkedByline({
        verses,
        bookName: "Genesis",
        chapterNumber: 1,
        bylineTemplate: "test template",
        maxRetries: 1,
        generateChunk: async () => "I cannot exceed the token limit for this.",
      }),
    ).rejects.toThrow("Failed to generate valid chunk");
  });

  it("detects model refusal", async () => {
    const verses = makeVerses(10);

    await expect(
      generateChunkedByline({
        verses,
        bookName: "Genesis",
        chapterNumber: 1,
        bylineTemplate: "test template",
        maxRetries: 0,
        generateChunk: async () =>
          "I'm sorry, I cannot generate this as it exceeds the token limit.",
      }),
    ).rejects.toThrow("model-refusal");
  });

  it("passes correct isFirst flag", async () => {
    const firstFlags: boolean[] = [];
    const verses = makeVerses(50);

    await generateChunkedByline({
      verses,
      bookName: "Test",
      chapterNumber: 1,
      bylineTemplate: "test template",
      chunkSize: 30,
      generateChunk: async ({ isFirst, startVerse, endVerse }) => {
        firstFlags.push(isFirst);
        return await mockGenerator("Test", 1)({ startVerse, endVerse });
      },
    });

    // 2 chunks: first=true, second=false
    expect(firstFlags).toEqual([true, false]);
  });
});

// --- splitBylineForTranslation ---

function makeStitchedByline(
  verseCount: number,
  bookName = "Psalms",
  chapter = 119,
) {
  const parts = [`# Line-by-Line Analysis of ${bookName} ${chapter}\n`];
  for (let v = 1; v <= verseCount; v++) {
    parts.push(
      `## ${bookName} ${chapter}:${v}\n> {verse:${bookName} ${chapter}:${v}}\n\n### Summary\nExplanation for verse ${v}.`,
    );
  }
  return parts.join("\n\n");
}

describe("splitBylineForTranslation", () => {
  it("returns single chunk for short byline (under threshold)", () => {
    const text = makeStitchedByline(BYLINE_CHUNK_THRESHOLD);
    const chunks = splitBylineForTranslation(text);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].chunkIndex).toBe(0);
    expect(chunks[0].totalChunks).toBe(1);
    expect(chunks[0].text).toBe(text);
  });

  it("splits long byline into multiple chunks", () => {
    const text = makeStitchedByline(176); // Psalms 119 size
    const chunks = splitBylineForTranslation(text);

    // 176 verses / 40 chunk size = ceil(4.4) = 5 chunks
    expect(chunks).toHaveLength(5);
    expect(chunks[0].verseCount).toBe(40);
    expect(chunks[1].verseCount).toBe(40);
    expect(chunks[2].verseCount).toBe(40);
    expect(chunks[3].verseCount).toBe(40);
    expect(chunks[4].verseCount).toBe(16);

    // Total verse count matches
    const totalVerses = chunks.reduce((s, c) => s + c.verseCount, 0);
    expect(totalVerses).toBe(176);
  });

  it("keeps the title on chunk 0 only", () => {
    const text = makeStitchedByline(176);
    const chunks = splitBylineForTranslation(text);

    expect(chunks[0].text).toContain("# Line-by-Line Analysis of Psalms 119");
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].text).not.toContain(
        "# Line-by-Line Analysis of Psalms 119",
      );
      expect(chunks[i].text.startsWith("## ")).toBe(true);
    }
  });

  it("preserves all verses across chunks (no gaps, no overlaps)", () => {
    const text = makeStitchedByline(176);
    const chunks = splitBylineForTranslation(text);

    const allVerses: number[] = [];
    for (const chunk of chunks) {
      const matches = [...chunk.text.matchAll(/^## Psalms 119:(\d+)/gm)];
      for (const m of matches) {
        allVerses.push(Number.parseInt(m[1], 10));
      }
    }

    // Exactly 176 unique verses 1..176, in order
    expect(allVerses.length).toBe(176);
    expect(new Set(allVerses).size).toBe(176);
    expect(allVerses[0]).toBe(1);
    expect(allVerses[allVerses.length - 1]).toBe(176);
    for (let i = 1; i < allVerses.length; i++) {
      expect(allVerses[i]).toBe(allVerses[i - 1] + 1);
    }
  });

  it("handles exactly threshold+1 verses", () => {
    const text = makeStitchedByline(BYLINE_CHUNK_THRESHOLD + 1);
    const chunks = splitBylineForTranslation(text);
    expect(chunks.length).toBeGreaterThan(1);
  });

  it("uses custom chunk size and threshold", () => {
    const text = makeStitchedByline(100);
    const chunks = splitBylineForTranslation(text, 25, 50);
    // 100 verses / 25 = 4 chunks
    expect(chunks).toHaveLength(4);
    expect(chunks[0].verseCount).toBe(25);
    expect(chunks[3].verseCount).toBe(25);
  });

  it("roundtrip: split then stitch recovers all headings", () => {
    const text = makeStitchedByline(100);
    const chunks = splitBylineForTranslation(text);
    const stitched = stitchBylineChunks(
      chunks.map((c) => ({ chunkIndex: c.chunkIndex, text: c.text })),
    );

    const originalHeadings = (text.match(/^## Psalms 119:\d+/gm) || []).length;
    const stitchedHeadings = (stitched.match(/^## Psalms 119:\d+/gm) || [])
      .length;
    expect(stitchedHeadings).toBe(originalHeadings);
  });

  it("includes complete text content of each verse", () => {
    const text = makeStitchedByline(50);
    const chunks = splitBylineForTranslation(text, 20, 10); // force 3 chunks

    // Every chunk should have its summaries
    for (const chunk of chunks) {
      const headings = (chunk.text.match(/^## Psalms 119:\d+/gm) || []).length;
      const summaries = (chunk.text.match(/### Summary/g) || []).length;
      const verseRefs = (chunk.text.match(/\{verse:Psalms 119:\d+\}/g) || [])
        .length;
      expect(summaries).toBe(headings);
      expect(verseRefs).toBe(headings);
    }
  });
});

// --- findVersesMissingSummary (completeness guard for the Mark 10:29 bug) ---

describe("findVersesMissingSummary", () => {
  const complete = `# Line-by-Line Analysis of Mark 10

## Mark 10:1
> Getting up, He went...
### Summary
Jesus travels to Judea and teaches the crowds.
### Analysis
Sets the scene for the teaching that follows.

## Mark 10:2
> Some Pharisees came...
### Summary
The Pharisees test Jesus with a question about divorce.
`;

  it("returns [] when every requested verse has a non-empty summary", () => {
    expect(findVersesMissingSummary(complete, 10, 1, 2)).toEqual([]);
  });

  it("flags a verse whose heading has no summary prose (only blockquote)", () => {
    const md = `## Mark 10:1
> a
### Summary
Real summary.

## Mark 10:2
> b
### Summary

## Mark 10:3
> c
### Summary
Another.`;
    expect(findVersesMissingSummary(md, 10, 1, 3)).toEqual([2]);
  });

  it("flags a verse whose heading is missing entirely", () => {
    const md = `## Mark 10:1
> a
### Summary
First.

## Mark 10:3
> c
### Summary
Third.`;
    expect(findVersesMissingSummary(md, 10, 1, 3)).toEqual([2]);
  });

  it("does NOT flag a verse that has prose under a renamed sub-header only", () => {
    const md = `## Mark 10:1
> a
### Analysis
Analysis-only prose still counts as content.`;
    expect(findVersesMissingSummary(md, 10, 1, 1)).toEqual([]);
  });

  it("recognises simple '## N' headings without a book/chapter prefix", () => {
    const md = `## 1
> a
### Summary
First.

## 2
> b
### Summary
`;
    expect(findVersesMissingSummary(md, 10, 1, 2)).toEqual([2]);
  });

  it("only checks the requested [start, end] range", () => {
    const md = `## Mark 10:1
> a
### Summary

## Mark 10:2
> b
### Summary
Present.`;
    // verse 1's summary is empty but out of range → only verse 2 is checked
    expect(findVersesMissingSummary(md, 10, 2, 2)).toEqual([]);
  });

  it("flags a trailing verse whose summary was truncated away", () => {
    const md = `## Mark 10:51
> a
### Summary
Bartimaeus asks to see.

## Mark 10:52
> b`;
    expect(findVersesMissingSummary(md, 10, 51, 52)).toEqual([52]);
  });
});

// --- extractVerseSummary ---

describe("extractVerseSummary", () => {
  // Shape taken verbatim from prod: GET /bible/book/explanation/19/139?explanationType=byline
  const PSALM_139 = `# Line-by-Line Analysis of Psalms 139

## Psalm 139:13
> For You formed my inward parts; You wove me in my mother's womb.

### Summary
You formed my inward parts and knit me together in my mother's womb.

## Psalm 139:14
> I will give thanks to You, for I am fearfully and wonderfully made.

### Summary
I praise you because I am fearfully and wonderfully made. The words mean God's design is awesome and valuable.

### Analysis
**Human dignity:**
- The body is not incidental; it is crafted.

## Psalm 139:15
> My frame was not hidden from You.

### Summary
My body was formed in secret, yet you saw me.`;

  it("returns only the requested verse's Summary section", () => {
    expect(extractVerseSummary(PSALM_139, 139, 14, 14)).toBe(
      "I praise you because I am fearfully and wonderfully made. The words mean God's design is awesome and valuable.",
    );
  });

  it("excludes the Analysis section — it is far too long for a widget", () => {
    const summary = extractVerseSummary(PSALM_139, 139, 14, 14);
    expect(summary).not.toContain("Human dignity");
    expect(summary).not.toContain("incidental");
  });

  it("joins a verse range in order", () => {
    expect(extractVerseSummary(PSALM_139, 139, 13, 14)).toBe(
      "You formed my inward parts and knit me together in my mother's womb. I praise you because I am fearfully and wonderfully made. The words mean God's design is awesome and valuable.",
    );
  });

  it("falls back to all prose when the Summary sub-header is missing or renamed", () => {
    // The Mark 10:29 class of bug: content exists under a different sub-header.
    const md = `## Mark 10:29
> a

### Analysis
Jesus answers about leaving home for the gospel.`;
    expect(extractVerseSummary(md, 10, 29, 29)).toBe(
      "Jesus answers about leaving home for the gospel.",
    );
  });

  it("returns null when the verse has no prose at all", () => {
    const md = `## Mark 10:52
> b`;
    expect(extractVerseSummary(md, 10, 52, 52)).toBeNull();
    expect(extractVerseSummary("", 10, 1, 1)).toBeNull();
    // Chapter present but the requested verse is not.
    expect(extractVerseSummary(PSALM_139, 139, 99, 99)).toBeNull();
  });

  it("strips markdown emphasis, bullets and links", () => {
    const md = `## John 3:16
### Summary
God **so** loved the _world_ that he gave his [only Son](https://x.test).
- A bullet line.`;
    expect(extractVerseSummary(md, 3, 16, 16)).toBe(
      "God so loved the world that he gave his only Son. A bullet line.",
    );
  });

  it("clamps to the widget budget at a word boundary", () => {
    // Sized from the constant rather than hardcoded: the cap has been raised
    // twice, and each time this fixture silently stopped exercising the clamp
    // instead of failing to say so.
    const long = "word "
      .repeat(Math.ceil((VERSE_SUMMARY_MAX_CHARS * 1.5) / 5))
      .trim();
    const summary = extractVerseSummary(
      `## John 3:16\n### Summary\n${long}`,
      3,
      16,
      16,
    );
    if (summary === null) throw new Error("expected a summary");
    expect(summary.length).toBeLessThanOrEqual(VERSE_SUMMARY_MAX_CHARS);
    expect(summary.endsWith("…")).toBe(true);
    // Never mid-word.
    expect(summary).not.toContain("wor…");
  });

  it("does not clamp content already within budget", () => {
    const md = "## John 3:16\n### Summary\nShort and sufficient.";
    expect(extractVerseSummary(md, 3, 16, 16)).toBe("Short and sufficient.");
  });

  // GH-265 UX follow-up: the cap was 220, which fired for about half of all
  // verses — measured across 336 verses the summaries run 73-606 chars
  // (median 234, p90 425). Real copy must now survive whole so the widget can
  // decide what fits from its own measured height.
  it("passes a realistically long summary through unclamped", () => {
    // 606 chars — the longest summary measured across 12 chapters.
    const realistic = `${"a".repeat(600)} tail`;
    const summary = extractVerseSummary(
      `## John 3:16\n### Summary\n${realistic}`,
      3,
      16,
      16,
    );
    if (summary === null) throw new Error("expected a summary");
    expect(summary.endsWith("…")).toBe(false);
    expect(summary.length).toBe(realistic.length);
  });
});

const MATTHEW_10_29_TO_31 = `## Matthew 10:29
> Are not two sparrows sold for a cent? And yet not one of them will fall to the ground apart from your Father.

### Summary
God cares about tiny things too, like sparrows. If he watches over sparrows, he cares even more for you, his people.

## Matthew 10:30
> But the very hairs of your head are all numbered.

### Summary
God knows every hair on your head. He sees every detail of your life, even the ones you never notice. Nothing that happens to you, cf. v. 29, escapes his care.

### Analysis
- **Care:** One. Two. Three. Four.

## Matthew 10:31
> So do not fear; you are more valuable than many sparrows.

### Summary
If God cares for sparrows, he cares much more for you. So don’t be afraid.`;

function threeSentences(verse: number) {
  return `Verse ${verse} opens the thought. It also adds a second point! Does it end with a third?`;
}

function bylineWithSummaries(
  chapterNumber: number,
  startVerse: number,
  endVerse: number,
  summaryFor: (verse: number) => string,
) {
  const sections: string[] = [];
  for (let v = startVerse; v <= endVerse; v++) {
    sections.push(
      `## Genesis ${chapterNumber}:${v}\n> Verse ${v} text.\n\n### Summary\n${summaryFor(v)}`,
    );
  }
  return sections.join("\n\n");
}

describe("findVersesWithShortSummary", () => {
  it("flags the Matthew 10 summaries under three sentences and only counts the Summary", () => {
    expect(findVersesWithShortSummary(MATTHEW_10_29_TO_31, 10, 29, 31)).toEqual(
      [29, 31],
    );
  });

  it("counts a verse with no summary at all as short", () => {
    expect(
      findVersesWithShortSummary(
        bylineWithSummaries(1, 1, 2, threeSentences),
        1,
        1,
        3,
      ),
    ).toEqual([3]);
  });
});

describe("countSentences", () => {
  it.each([
    ["Ps. 23 says so.", 1],
    ["Paul cites Gen. 50:20 and Rom. 5:3 here.", 1],
    ["Mr. Smith left early. He came back, etc.", 2],
    ["He wept. Then he rose! Did they see?", 3],
    ["यह पहला वाक्य है। यह दूसरा है। और तीसरा।", 3],
    ["No ending punctuation at all", 1],
  ])("counts %p as %p", (text, expected) => {
    expect(countSentences(text)).toBe(expected);
  });
});

describe("findVersesWithShortSummary on other layouts", () => {
  it("does not count a quoted verse line as part of the Summary", () => {
    const output = `## Matthew 10:29

"Are not two sparrows sold for a cent? And yet not one of them will fall to the ground apart from your Father." (NASB)

### Summary
God cares about tiny things too, like sparrows.`;
    expect(findVersesWithShortSummary(output, 10, 29, 29)).toEqual([29]);
  });

  it("reads an inline bold Summary label and stops at the Analysis label", () => {
    const output = `## Matthew 10:29
> Are not two sparrows sold for a cent?

**Summary:** God cares about tiny things too.

**Analysis:**
- One point here. Another point. A third point.`;
    expect(findVersesWithShortSummary(output, 10, 29, 29)).toEqual([29]);
  });

  it("does not take Analysis prose under a sub-header that mentions summary", () => {
    const output = `## Matthew 10:29
> Are not two sparrows sold for a cent?

### Summary
God cares about tiny things too.

### Analysis
#### Summary of the point
- One point here. Another point. A third point.`;
    expect(findVersesWithShortSummary(output, 10, 29, 29)).toEqual([29]);
  });
});

describe("summary minimum in chunked generation", () => {
  for (const [name, generate] of [
    ["generateChunkedByline", generateChunkedByline],
    ["generateChunkedBylineParallel", generateChunkedBylineParallel],
  ] as const) {
    it(`${name} retries a chunk with short summaries, naming the verses`, async () => {
      const prompts: string[] = [];
      const result = await generate({
        verses: makeVerses(5),
        bookName: "Genesis",
        chapterNumber: 1,
        bylineTemplate: "test template",
        maxRetries: 1,
        generateChunk: async ({ prompt, startVerse, endVerse }) => {
          prompts.push(prompt);
          return bylineWithSummaries(1, startVerse, endVerse, (v) =>
            prompts.length === 1 && v === 4 ? "Too short." : threeSentences(v),
          );
        },
      });

      expect(prompts).toHaveLength(2);
      expect(prompts[1]).toContain("verse 4");
      expect(findVersesWithShortSummary(result, 1, 1, 5)).toEqual([]);
    });

    it(`${name} keeps the best attempt instead of failing when summaries stay short`, async () => {
      let calls = 0;
      const result = await generate({
        verses: makeVerses(4),
        bookName: "Genesis",
        chapterNumber: 1,
        bylineTemplate: "test template",
        maxRetries: 2,
        generateChunk: async ({ startVerse, endVerse }) => {
          calls++;
          const shortVerses = calls === 2 ? [1] : [1, 2, 3];
          return bylineWithSummaries(1, startVerse, endVerse, (v) =>
            shortVerses.includes(v) ? "Short." : threeSentences(v),
          );
        },
      });

      expect(calls).toBe(3);
      expect(findVersesWithShortSummary(result, 1, 1, 4)).toEqual([1]);
    });
  }
});

describe("generateBylineWithSummaryMinimum", () => {
  it("asks again for the verses whose summary is short and returns the full answer", async () => {
    const prompts: string[] = [];
    const result = await generateBylineWithSummaryMinimum({
      prompt: "single shot prompt",
      chapterNumber: 1,
      startVerse: 1,
      endVerse: 3,
      generate: async (prompt) => {
        prompts.push(prompt);
        return bylineWithSummaries(1, 1, 3, (v) =>
          prompts.length === 1 && v === 2 ? "Short." : threeSentences(v),
        );
      },
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toBe("single shot prompt");
    expect(prompts[1]).toContain("verse 2");
    expect(findVersesWithShortSummary(result, 1, 1, 3)).toEqual([]);
  });

  it("never prefers a retry that dropped verses over a complete answer", async () => {
    let calls = 0;
    const result = await generateBylineWithSummaryMinimum({
      prompt: "single shot prompt",
      chapterNumber: 1,
      startVerse: 1,
      endVerse: 10,
      generate: async () => {
        calls++;
        return calls === 1
          ? bylineWithSummaries(1, 1, 10, (v) =>
              v <= 4 ? "Short." : threeSentences(v),
            )
          : bylineWithSummaries(1, 1, 8, threeSentences);
      },
    });

    expect(calls).toBe(2);
    expect(findVersesMissingSummary(result, 1, 1, 10)).toEqual([]);
  });
});
