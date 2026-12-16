export const FEATURE_FLAGS = {
  READING_PLANS: "reading-plans",
} as const;

export type FeatureFlagKey = (typeof FEATURE_FLAGS)[keyof typeof FEATURE_FLAGS];

export const FEATURE_FLAG_DESCRIPTIONS: Record<FeatureFlagKey, string> = {
  "reading-plans":
    "Reading Plans menu entry in the app, and starting a new plan run",
};

export const FEATURE_FLAG_KEYS: readonly string[] =
  Object.values(FEATURE_FLAGS);

export const isDeclaredFlag = (key: string): boolean =>
  FEATURE_FLAG_KEYS.includes(key);

export const DEFINITIONS_CACHE_KEY = "feature-flags:definitions";
