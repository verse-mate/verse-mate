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

export const COMMENT_REPORT_REASONS = [
  "insult",
  "hatred",
  "sexual",
  "violence",
  "spam",
  "worried",
  "other",
] as const;

export type CommentReportReason = (typeof COMMENT_REPORT_REASONS)[number];

export const PERSON_REPORT_REASONS = ["name", "picture", "behavior"] as const;

export type PersonReportReason = (typeof PERSON_REPORT_REASONS)[number];

export const ITEM_KINDS = [
  "refused",
  "help",
  "reported_comment",
  "reported_person",
] as const;

export type ItemKind = (typeof ITEM_KINDS)[number];

export const DECISIONS = [
  "publish",
  "keep_refused",
  "answered",
  "remove",
  "keep",
  "hide",
  "no_action",
] as const;

export type Decision = (typeof DECISIONS)[number];

export const TERMS_VERSION = 1;
export const COMMENT_MAX_LENGTH = 1000;
export const NOTE_MAX_LENGTH = 500;
export const STOP_REASON_MAX_LENGTH = 500;
export const CONTEXT_COMMENTS = 10;
export const WAIT_LIMIT_MS = 24 * 60 * 60 * 1000;
export const KEEP_COPIES_MS = 90 * 24 * 60 * 60 * 1000;
