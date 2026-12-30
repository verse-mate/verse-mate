import { describe, expect, it } from "bun:test";
import { validateDevotional } from "./devotional-validation";

const books = new Map([
  ["Genesis", 1],
  ["Psalms", 19],
  ["John", 43],
  ["Romans", 45],
  ["1 John", 62],
]);

const verseCounts = new Map([
  ["1:1", 31],
  ["1:8", 22],
  ["1:49", 33],
  ["1:50", 26],
  ["19:23", 6],
  ["43:6", 71],
  ["45:8", 39],
  ["45:9", 33],
  ["62:5", 21],
]);

const romans8 = {
  segments: [{ book_id: 45, chapter_start: 8, chapter_end: 8 }],
};

const filler = (words: number) =>
  Array.from({ length: words }, (_, i) => `word${i}`).join(" ");

const MEDITATION =
  "What would change today if you believed the verdict is final?";

function devotional({
  title = "No condemnation",
  paragraphs = [
    `Paul opens with a verdict (Romans 8:1). ${filler(60)}`,
    `The Spirit helps us in weakness (Romans 8:26). ${filler(50)}`,
    `Nothing can separate us from that love (Romans 8:38-39). ${filler(40)}`,
  ],
  meditation = MEDITATION,
} = {}) {
  return `# ${title}\n\n${paragraphs.join("\n\n")}\n\n> ${meditation}\n`;
}

function withCitation(citation: string) {
  return devotional({
    paragraphs: [
      `Paul opens with a verdict (Romans 8:1). ${filler(60)}`,
      `See also ${citation}. ${filler(50)}`,
      `More ${filler(40)}`,
    ],
  });
}

function withSentence(sentence: string) {
  return devotional({
    paragraphs: [
      `Paul opens with a verdict (Romans 8:1). ${filler(60)}`,
      `${sentence} ${filler(50)}`,
      `More ${filler(40)}`,
    ],
  });
}

function sized(words: number) {
  return devotional({
    paragraphs: ["(Romans 8:1)", "x", `y ${filler(words - 4)}`],
  });
}

const check = (text: string, day = romans8) =>
  validateDevotional({ text, day, books, verseCounts });

describe("validateDevotional", () => {
  it("passes a devotional in the agreed shape", () => {
    expect(check(devotional())).toEqual([]);
  });

  it("accepts Psalm as the singular of Psalms", () => {
    expect(check(withCitation("(Psalm 23:1-6)"))).toEqual([]);
  });

  it("accepts the bounds: 150 and 250 words of paragraphs and a 60-character title", () => {
    expect(check(sized(150))).toEqual([]);
    expect(check(sized(250))).toEqual([]);
    expect(check(devotional({ title: "t".repeat(60) }))).toEqual([]);
  });

  it("does not count the title or the Meditation", () => {
    expect(
      check(
        devotional({
          title: "t ".repeat(29),
          paragraphs: ["(Romans 8:1)", "x", `y ${filler(246)}`],
          meditation: `${filler(30)} today?`,
        }),
      ),
    ).toEqual([]);
  });

  it.each([149, 251])("rejects %i words", (words) => {
    expect(check(sized(words))).toEqual([`has ${words} words, not 150 to 250`]);
  });

  it.each([2, 6])("rejects %i paragraphs", (count) => {
    const each = Math.floor(200 / count);
    const paragraphs = Array.from(
      { length: count },
      (_, i) => `${i === 0 ? "(Romans 8:1) " : ""}${filler(each)}`,
    );
    expect(check(devotional({ paragraphs }))).toEqual([
      `has ${count} paragraphs, not 3 to 5`,
    ]);
  });

  it("rejects a title over 60 characters", () => {
    expect(check(devotional({ title: "t".repeat(61) }))).toEqual([
      "title is longer than 60 characters",
    ]);
  });

  it("rejects a devotional without a title line", () => {
    const text = devotional().replace("# No condemnation", "No condemnation");
    expect(check(text)).toContain("starts without a # title line");
  });

  it.each([
    ["a prayer", "Lord, keep us close today."],
    ["two sentences", "Paul says it is final. Do you believe him?"],
    ["two questions", "Is it final? Do you believe it?"],
  ])("rejects a Meditation that is %s", (_, meditation) => {
    expect(check(devotional({ meditation }))).toEqual([
      "Meditation is not one question ending in ?",
    ]);
  });

  it("rejects text that does not end with a Meditation", () => {
    const text = devotional().replace(/\n\n> .*\n$/, "\n");
    expect(check(text)).toContain("does not end with a > Meditation question");
  });

  it("rejects a reference to another book at the same chapter as the day", () => {
    const text = devotional({
      paragraphs: [
        `The flood waters recede (Genesis 8:1). ${filler(60)}`,
        `More ${filler(50)}`,
        `More ${filler(40)}`,
      ],
    });
    expect(check(text)).toEqual(["cites nothing inside the day's passages"]);
  });

  it.each([
    ["Romans 8:30", false],
    ["Romans 8:31", true],
    ["Romans 9:5", true],
    ["Romans 9:6", false],
    ["Romans 8:20-31", true],
  ])(
    "counts %s inside a day of Romans 8:31 to 9:5: %p",
    (reference, inside) => {
      const day = {
        segments: [
          {
            book_id: 45,
            chapter_start: 8,
            verse_start: 31,
            chapter_end: 9,
            verse_end: 5,
          },
        ],
      };
      const text = devotional({
        paragraphs: [
          `Paul writes (${reference}). ${filler(60)}`,
          `More ${filler(50)}`,
          `More ${filler(40)}`,
        ],
      });
      expect(check(text, day)).toEqual(
        inside ? [] : ["cites nothing inside the day's passages"],
      );
    },
  );

  it.each([
    "Genesis 51:1",
    "Psalm 23:7",
    "Romans 8:38-40",
    "Romans 8:39-38",
    "Romans 8:0",
    "1 John 6:1",
  ])("rejects a reference to %s, which does not exist", (reference) => {
    expect(check(withCitation(`(${reference})`))).toEqual([
      `cites ${reference}, which does not exist`,
    ]);
  });

  it("checks a reference written in the prose, not only in parentheses", () => {
    expect(check(withCitation("what Genesis 51:1 says"))).toEqual([
      "cites Genesis 51:1, which does not exist",
    ]);
  });

  it.each([
    ["(Psalm 23:1, 7)", "Psalm 23:1, 7"],
    ["(Romans 8:28; 9:99)", "9:99"],
    ["(Romans 8:28; Hezekiah 3:4)", "Hezekiah 3:4"],
    ["(see Hezekiah 3:4)", "see Hezekiah 3:4"],
    ["(Hezekiah 3)", "Hezekiah 3"],
    ["(Genesis 49-51)", "Genesis 49-51"],
    ["(Romans 8:38—40)", "Romans 8:38—40"],
    ["(Romans 8:39-9:2)", "Romans 8:39-9:2"],
    ["(Song of Songs 2:4)", "Song of Songs 2:4"],
  ])("rejects the citation %s, not in the agreed form", (citation, part) => {
    expect(check(withCitation(citation))).toContain(
      `cites (${part}), not in the form Book C:V or Book C:V-V`,
    );
  });

  it.each([
    [
      "straight",
      'Paul names "no condemnation" for those in Christ (Romans 8:1).',
    ],
    ["curly", "Paul names “no condemnation” for those in Christ (Romans 8:1)."],
    ["a question", 'Paul asks, "Who will separate us?" (Romans 8:35).'],
    ["a prose reference", 'In Romans 8:1 Paul names "no condemnation" for us.'],
  ])("accepts a short Scripture phrase in %s form", (_, sentence) => {
    expect(check(withSentence(sentence))).toEqual([]);
  });

  it("accepts three phrases of 12 words", () => {
    const phrase = `"${filler(12)}"`;
    expect(
      check(
        withSentence(
          `He says ${phrase} (Romans 8:1). Then ${phrase} (Romans 8:2). And ${phrase} (Romans 8:3).`,
        ),
      ),
    ).toEqual([]);
  });

  it("rejects a quoted phrase of 13 words", () => {
    const phrase = filler(13);
    expect(check(withSentence(`He says "${phrase}" (Romans 8:1).`))).toEqual([
      `quotes "${phrase}", longer than 12 words`,
    ]);
  });

  it("rejects four quoted phrases", () => {
    expect(
      check(
        withSentence(
          'He says "a" (Romans 8:1). Then "b" (Romans 8:2). And "c" (Romans 8:3). Also "d" (Romans 8:4).',
        ),
      ),
    ).toEqual(["quotes 4 phrases, more than 3"]);
  });

  it("rejects a quoted phrase in a sentence that cites no reference", () => {
    expect(
      check(withSentence('Paul names "no condemnation" for those in Christ.')),
    ).toEqual([
      'quotes "no condemnation" in a sentence that cites no reference',
    ]);
  });

  it.each([
    [
      "names the chapter only",
      'Romans 8 says "no condemnation" for us.',
      "no condemnation",
    ],
    [
      "follows a cited question",
      'Paul asks, "Who will separate us?" (Romans 8:35). He adds "nothing can".',
      "nothing can",
    ],
  ])("rejects a quoted phrase whose sentence %s", (_, sentence, phrase) => {
    expect(check(withSentence(sentence))).toEqual([
      `quotes "${phrase}" in a sentence that cites no reference`,
    ]);
  });

  it("holds the Meditation to the quotation rules", () => {
    expect(
      check(devotional({ meditation: 'Where do you hear "no condemnation"?' })),
    ).toEqual([
      'quotes "no condemnation" in a sentence that cites no reference',
    ]);
    const three = 'He says "a", "b" and "c" (Romans 8:1).';
    expect(
      check(
        withSentence(three).replace(
          MEDITATION,
          'Where do you hear "d" (Romans 8:2)?',
        ),
      ),
    ).toEqual(["quotes 4 phrases, more than 3"]);
  });

  it("rejects a quoted phrase in the title", () => {
    expect(check(devotional({ title: 'Paul says "no condemnation"' }))).toEqual(
      ["has a quotation in the title"],
    );
  });

  it.each([
    ["single curly", "‘walk by the Spirit’"],
    ["single straight", "'walk by the Spirit'"],
    ["guillemet", "«walk by the Spirit»"],
  ])("rejects a phrase in %s quotation marks", (_, quoted) => {
    expect(check(withSentence(`Walk ${quoted} (Romans 8:4).`))).toEqual([
      "contains a quotation mark other than double quotation marks",
    ]);
  });

  it("rejects an unpaired double quotation mark", () => {
    expect(
      check(withSentence('Paul says "walk by the Spirit (Romans 8:4).')),
    ).toEqual(["has an unpaired quotation mark"]);
  });

  it.each([
    "NASB",
    "NASB1995",
    "KJV",
    "NKJV",
    "ESV",
    "NIV",
    "NLT",
    "CSB",
    "HCSB",
    "RSV",
    "NRSV",
    "ASV",
    "LSB",
    "BSB",
    "NET",
    "AMP",
    "MSG",
    "King James",
    "King James Version",
    "New International Version",
    "English Standard Version",
    "American Standard Version",
    "Revised Standard Version",
    "Legacy Standard Bible",
    "Christian Standard Bible",
    "Berean Standard Bible",
    "New Living Translation",
  ])("rejects naming the %s", (version) => {
    expect(
      check(withSentence(`The ${version} reads it plainly (Romans 8:1).`)),
    ).toEqual([`names a Bible version (${version})`]);
  });

  it("allows apostrophes inside words", () => {
    expect(
      check(
        withCitation("God’s love, the Spirit's help and the disciples' faith"),
      ),
    ).toEqual([]);
  });

  it.each([
    ["a quote line inside a paragraph", "Text\n> a stray quote"],
    ["a heading line inside a paragraph", "Text\n## Sub heading"],
    ["a list", "- one\n- two"],
    ["a link", "[read more](https://example.com)"],
    ["an image", "![cover](cover.png)"],
    ["bold text", "**strong**"],
    ["raw HTML", "<b>bold</b>"],
    ["a bare web address", "read more at www.example.com"],
  ])("rejects %s", (_, markup) => {
    expect(check(withCitation(markup))).toContain(
      "has Markdown other than the title and the Meditation",
    );
  });

  it.each([
    ["title", { title: "[Read](https://example.com)" }],
    ["Meditation", { meditation: "Where is *your* hope today?" }],
  ])("rejects Markdown in the %s", (_, part) => {
    expect(check(devotional(part))).toEqual([
      "has Markdown other than the title and the Meditation",
    ]);
  });
});
