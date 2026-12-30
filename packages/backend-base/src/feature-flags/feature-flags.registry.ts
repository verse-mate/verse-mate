export const FEATURE_FLAGS = {
  READING_PLANS: "reading-plans",
  PLAN_GROUPS: "plan-groups",
  PLAN_COMMENTS: "plan-comments",
  MEMORIZE: "memorize",
} as const;

export type FeatureFlagKey = (typeof FEATURE_FLAGS)[keyof typeof FEATURE_FLAGS];

export const FEATURE_FLAG_DESCRIPTIONS: Record<FeatureFlagKey, string> = {
  "reading-plans":
    "Reading Plans menu entry in the app, and starting a new plan run",
  "plan-groups":
    "Starting a plan with friends. Off stops new shared plans only: those already started go on, and so do their invitations",
  "plan-comments":
    "Comments on each day of a shared plan, read for its host. Off hides them and refuses new ones, without erasing any",
  memorize:
    "Memorize: the menu entry and the Memorize button on a verse, in the app and on the web",
};

export const FEATURE_FLAG_KEYS: readonly string[] =
  Object.values(FEATURE_FLAGS);

export const isDeclaredFlag = (key: string): boolean =>
  FEATURE_FLAG_KEYS.includes(key);

export const DEFINITIONS_CACHE_KEY = "feature-flags:definitions";
