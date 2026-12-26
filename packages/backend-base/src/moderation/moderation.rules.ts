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
export const CONTEXT_COMMENTS = 10;
export const WAIT_LIMIT_MS = 24 * 60 * 60 * 1000;
