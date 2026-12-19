import { describe, expect, it } from "bun:test";
import ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import { BYLINE_SUMMARY_REQUIREMENT } from "./byline-chunking";
import { getExplanationTypePrompt } from "./prompt-utils";

const unreachableDb = {
  getOrCreateConnection: () => {
    throw new Error("no database in this test");
  },
};

describe("getExplanationTypePrompt", () => {
  it("adds the summary sentence minimum to the byline prompt", async () => {
    const { prompt } = await getExplanationTypePrompt(
      ExplanationTypeEnum.byline,
      "Matthew",
      10,
      unreachableDb,
      "en-US",
    );
    expect(prompt).toContain(BYLINE_SUMMARY_REQUIREMENT);
  });

  it("leaves the other explanation types alone", async () => {
    const { prompt } = await getExplanationTypePrompt(
      ExplanationTypeEnum.summary,
      "Matthew",
      10,
      unreachableDb,
      "en-US",
    );
    expect(prompt).not.toContain(BYLINE_SUMMARY_REQUIREMENT);
  });
});
