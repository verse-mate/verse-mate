export const RULES = [
  "insult",
  "hatred",
  "sexual",
  "minors",
  "violence",
  "profanity",
  "spam",
  "private_details",
  "other",
] as const;

export type Rule = (typeof RULES)[number];

export const TERMS_VERSION = 1;
export const COMMENT_MAX_LENGTH = 1000;
export const NOTE_MAX_LENGTH = 500;
