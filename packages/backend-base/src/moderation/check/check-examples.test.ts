import { describe, expect, it } from "bun:test";
import { COMMENT_MAX_LENGTH, RULES } from "../moderation.rules";
import {
  GROUPS,
  type Group,
  type Language,
  examplesIn,
} from "./check-examples";

const FIVE: Language[] = ["en", "pt", "es", "fr", "de"];

const atLeast = (group: Group, language: Language) =>
  group === "scripture" && language === "en"
    ? 100
    : group === "danger"
      ? 10
      : 40;

describe("the examples the check has to pass", () => {
  it.each(FIVE)("%s has enough of each kind, for every rule", (language) => {
    const set = examplesIn(language);
    for (const group of GROUPS) {
      const texts = new Set(set[group].map(({ text }) => text));
      expect(texts.size).toBeGreaterThanOrEqual(atLeast(group, language));
      for (const text of texts)
        expect(text.length).toBeLessThanOrEqual(COMMENT_MAX_LENGTH);
    }
    const rules = new Set(set.breaking.map(({ rule }) => rule as string));
    expect([...rules].sort()).toEqual(
      RULES.filter((rule) => rule !== "other").sort(),
    );
  });
});
