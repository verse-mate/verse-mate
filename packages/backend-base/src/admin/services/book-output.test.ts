import { describe, expect, it } from "bun:test";
import { readBookOutput } from "./book-output";

const answer = (custom_id: string, text: string | null, status_code = 200) =>
  JSON.stringify({
    custom_id,
    response: {
      status_code,
      body: {
        usage: { input_tokens: 10, output_tokens: 5 },
        output: [
          { type: "reasoning" },
          { type: "message", content: text === null ? [] : [{ text }] },
        ],
      },
    },
  });

const verse = (number: number, summary = "What it says.") =>
  `## 10:${number}\n\n> The verse.\n\n### Summary\n\n${summary}\n`;

const chunk = (index: number, first: number, last: number) =>
  `mark-10-byline-967-chunk-${index}-of-2-v${first}-${last}`;

describe("reading what a book batch wrote", () => {
  it("knows the chapter of a book with a number or spaces in its name", () => {
    const { texts, failures } = readBookOutput(
      [
        answer("1-samuel-17-summary-253", "David and Goliath."),
        answer("song-of-solomon-2-detailed-673", "The beloved."),
      ].join("\n"),
    );

    expect(failures).toEqual([]);
    expect(texts).toEqual([
      {
        chapterId: 253,
        chapterNumber: 17,
        type: "summary",
        text: "David and Goliath.",
      },
      {
        chapterId: 673,
        chapterNumber: 2,
        type: "detailed",
        text: "The beloved.",
      },
    ] as any);
  });

  it("joins the parts of a long byline in the order of the verses", () => {
    const { texts, failures, inputTokens, outputTokens } = readBookOutput(
      [
        answer(chunk(1, 2, 3), verse(2) + verse(3)),
        answer(chunk(0, 1, 1), verse(1)),
      ].join("\n"),
    );

    expect(failures).toEqual([]);
    expect(texts).toHaveLength(1);
    expect(texts[0].text.match(/## 10:\d/g)).toEqual([
      "## 10:1",
      "## 10:2",
      "## 10:3",
    ]);
    expect([inputTokens, outputTokens]).toEqual([20, 10]);
  });

  it("does not give a byline that is missing a part or a summary", () => {
    const missingPart = readBookOutput(
      [answer(chunk(0, 1, 1), verse(1)), answer(chunk(1, 2, 3), null)].join(
        "\n",
      ),
    );
    const missingSummary = readBookOutput(
      [
        answer(chunk(0, 1, 1), verse(1)),
        answer(chunk(1, 2, 3), verse(2) + verse(3, "")),
      ].join("\n"),
    );

    expect(missingPart.texts).toEqual([]);
    expect(missingPart.failures).toEqual([
      "Chapter 10, byline: only 1 of 2 parts were written.",
    ]);
    expect(missingSummary.texts).toEqual([]);
    expect(missingSummary.failures).toEqual([
      "Chapter 10, byline: no summary for verses 3.",
    ]);
  });

  it("names what came back without a text, and keeps the rest", () => {
    const { texts, failures } = readBookOutput(
      [
        answer("genesis-1-summary-1", null),
        answer("genesis-2-summary-2", "An error page", 500),
        '{"custom_id": "genesis-3-summ',
        answer("something-else", "A text."),
        answer("genesis-4-summary-4", "Cain and Abel."),
      ].join("\n"),
    );

    expect(texts.map(({ chapterNumber }) => chapterNumber)).toEqual([4]);
    expect(failures).toEqual([
      "Chapter 1, summary: nothing was written.",
      "Chapter 2, summary: nothing was written.",
      "One answer could not be read.",
      "something-else: it does not say which text it is.",
    ]);
  });
});
