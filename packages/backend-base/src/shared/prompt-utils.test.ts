import { afterEach, describe, expect, it, spyOn } from "bun:test";
import ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import { UserPromptRepository } from "../bible/repository/user-prompt.repository";
import { BYLINE_SUMMARY_REQUIREMENT } from "./byline-chunking";
import { getExplanationTypePrompt } from "./prompt-utils";

const activePrompt = spyOn(
  UserPromptRepository.prototype,
  "getActivePromptByType",
);

afterEach(() => {
  activePrompt.mockReset();
});

describe("getExplanationTypePrompt", () => {
  it("adds the summary sentence minimum to the byline template stored in the database", async () => {
    activePrompt.mockResolvedValue({
      prompt_template: "Stored byline template for {bookName} {chapterNumber}",
    } as never);

    const { prompt } = await getExplanationTypePrompt(
      ExplanationTypeEnum.byline,
      "Matthew",
      10,
      {},
      "en-US",
    );

    expect(prompt).toStartWith("Stored byline template for Matthew 10");
    expect(prompt).toContain(BYLINE_SUMMARY_REQUIREMENT);
  });

  it("adds it to the built-in byline template when none is stored", async () => {
    activePrompt.mockResolvedValue(undefined as never);

    const { prompt } = await getExplanationTypePrompt(
      ExplanationTypeEnum.byline,
      "Matthew",
      10,
      {},
      "en-US",
    );

    expect(prompt).toContain(BYLINE_SUMMARY_REQUIREMENT);
  });

  it("leaves the other explanation types alone", async () => {
    activePrompt.mockResolvedValue({
      prompt_template: "Stored summary template",
    } as never);

    const { prompt } = await getExplanationTypePrompt(
      ExplanationTypeEnum.summary,
      "Matthew",
      10,
      {},
      "en-US",
    );

    expect(prompt).not.toContain(BYLINE_SUMMARY_REQUIREMENT);
  });
});
