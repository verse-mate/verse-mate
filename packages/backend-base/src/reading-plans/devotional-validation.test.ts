import { describe, expect, it } from "bun:test";
import { validateDevotional } from "./devotional-validation";

const books = new Map([
  ["Genesis", 1],
  ["Psalms", 19],
  ["Romans", 45],
]);

const verseCounts = new Map([
  ["1:1", 31],
  ["1:50", 26],
  ["19:23", 6],
  ["45:8", 39],
]);

const day = {
  segments: [{ book_id: 45, chapter_start: 8, chapter_end: 8 }],
};

const filler = (words: number) =>
  Array.from({ length: words }, (_, i) => `word${i}`).join(" ");

function devotional({
  title = "No condemnation",
  paragraphs = [
    `Paul opens with a verdict (Romans 8:1). ${filler(110)}`,
    `The Spirit helps us in weakness (Romans 8:26). ${filler(100)}`,
    `Nothing can separate us from that love (Romans 8:38-39). ${filler(90)}`,
  ],
  prayer = "Father, thank you that in Christ there is no condemnation. Keep us close today.",
} = {}) {
  return `# ${title}\n\n${paragraphs.join("\n\n")}\n\n> ${prayer}\n`;
}

const check = (text: string) =>
  validateDevotional({ text, day, books, verseCounts });

const wordsOf = (text: string) =>
  text
    .split("\n")
    .filter((line) => !line.startsWith("# "))
    .join(" ")
    .replace(/^>\s*/gm, "")
    .split(/\s+/)
    .filter((w) => w && w !== ">").length;

describe("validateDevotional", () => {
  it("passes a devotional in the agreed shape", () => {
    expect(check(devotional())).toEqual([]);
  });

  it("accepts Psalm as the singular of Psalms", () => {
    const text = devotional({
      paragraphs: [
        `Paul opens with a verdict (Romans 8:1). ${filler(110)}`,
        `The shepherd psalm says the same (Psalm 23:1-6). ${filler(100)}`,
        `Nothing can separate us (Romans 8:38-39). ${filler(90)}`,
      ],
    });
    expect(check(text)).toEqual([]);
  });

  it.each([299, 501])("rejects %i words", (target) => {
    const base = devotional({ paragraphs: ["(Romans 8:1)", "x", "y"] });
    const pad = target - wordsOf(base);
    const text = devotional({
      paragraphs: ["(Romans 8:1)", "x", `y ${filler(pad)}`],
    });
    expect(wordsOf(text)).toBe(target);
    expect(check(text)).toContainEqual(expect.stringContaining("words"));
  });

  it.each([2, 6])("rejects %i paragraphs", (count) => {
    const each = Math.floor(380 / count);
    const paragraphs = Array.from(
      { length: count },
      (_, i) => `${i === 0 ? "(Romans 8:1) " : ""}${filler(each)}`,
    );
    expect(check(devotional({ paragraphs }))).toContainEqual(
      expect.stringContaining("paragraphs"),
    );
  });

  it("rejects a title over 60 characters", () => {
    expect(check(devotional({ title: "t".repeat(61) }))).toContainEqual(
      expect.stringContaining("title"),
    );
  });

  it("rejects a prayer of four sentences", () => {
    expect(
      check(devotional({ prayer: "Lord, hear us. Keep us. Lead us. Amen." })),
    ).toContainEqual(expect.stringContaining("prayer"));
  });

  it("rejects a devotional that cites nothing inside the day's passages", () => {
    const text = devotional({
      paragraphs: [
        `In the beginning (Genesis 1:1). ${filler(110)}`,
        `More ${filler(100)}`,
        `More ${filler(90)}`,
      ],
    });
    expect(check(text)).toContainEqual(
      expect.stringContaining("day's passages"),
    );
  });

  it.each(["Genesis 51:1", "Psalm 23:7", "Romans 8:38-40"])(
    "rejects a reference to %s, which does not exist",
    (reference) => {
      const text = devotional({
        paragraphs: [
          `Paul opens with a verdict (Romans 8:1). ${filler(110)}`,
          `See also (${reference}). ${filler(100)}`,
          `More ${filler(90)}`,
        ],
      });
      expect(check(text)).toContainEqual(expect.stringContaining(reference));
    },
  );

  it("rejects a reference to a book it does not know", () => {
    const text = devotional({
      paragraphs: [
        `Paul opens with a verdict (Romans 8:1). ${filler(110)}`,
        `See also (Hezekiah 3:4). ${filler(100)}`,
        `More ${filler(90)}`,
      ],
    });
    expect(check(text)).toContainEqual(expect.stringContaining("Hezekiah 3:4"));
  });

  it.each([
    ["straight", '"walk by the Spirit"'],
    ["curly", "“walk by the Spirit”"],
  ])("rejects a phrase in %s quotation marks", (_, quoted) => {
    const text = devotional({
      paragraphs: [
        `Paul says to ${quoted} (Romans 8:4). ${filler(110)}`,
        `More ${filler(100)}`,
        `More ${filler(90)}`,
      ],
    });
    expect(check(text)).toContainEqual(expect.stringContaining("quotation"));
  });

  it("rejects text that is not title, paragraphs, then a prayer", () => {
    const text = devotional().replace(/\n\n> .*\n$/, "\n");
    expect(check(text)).toContainEqual(expect.stringContaining("prayer"));
  });
});
