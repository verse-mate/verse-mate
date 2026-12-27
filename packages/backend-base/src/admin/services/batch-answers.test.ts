import { describe, expect, it } from "bun:test";
import { joinParts, readAnswers, topicsIn } from "./batch-answers";
import { readBookOutput } from "./book-output";

const line = (custom_id: string, body: object) =>
  JSON.stringify({ custom_id, response: { status_code: 200, body } });

const cut = (custom_id: string, text: string) =>
  line(custom_id, {
    status: "incomplete",
    incomplete_details: { reason: "max_output_tokens" },
    output_text: text,
  });

const whole = (custom_id: string, output_text: string) =>
  line(custom_id, { status: "completed", output_text });

describe("reading what a batch wrote", () => {
  it("does not take for a text one that was cut short", () => {
    const { answers } = readAnswers(
      [
        cut("translate|John|1|summary|pt|7", "No princípio era o"),
        whole("translate|John|2|summary|pt|8", "Um casamento."),
      ].join("\n"),
    );

    expect(joinParts(answers)).toEqual([
      { id: "translate|John|1|summary|pt|7", problem: "it was cut short." },
      { id: "translate|John|2|summary|pt|8", text: "Um casamento." },
    ]);
  });

  it("names the text of a book that was cut short, and keeps the rest", () => {
    const { texts, failures } = readBookOutput(
      [
        cut("john-1-detailed-998", "In the beginning was the"),
        whole("john-2-detailed-999", "A wedding."),
      ].join("\n"),
    );

    expect(texts.map(({ chapterNumber }) => chapterNumber)).toEqual([2]);
    expect(failures).toEqual(["Chapter 1, detailed: it was cut short."]);
  });

  it("does not join a translation when one of its parts was cut short", () => {
    const part = "translate|John|1|byline|pt|9|chunk|";
    const { answers } = readAnswers(
      [whole(`${part}0|of|2`, "Um."), cut(`${part}1|of|2`, "Do")].join("\n"),
    );

    expect(joinParts(answers)).toEqual([
      {
        id: "translate|John|1|byline|pt|9",
        problem: "only 1 of 2 parts were written.",
      },
    ]);
  });

  it("names a found topic even when its name is not a text", () => {
    const topics = topicsIn({
      id: "discover",
      text: JSON.stringify([{ name: 7 }, { name: { en: "Hope" } }, "Grace"]),
    });

    expect(topics.map(({ id }) => typeof id)).toEqual([
      "string",
      "string",
      "string",
    ]);
  });
});
