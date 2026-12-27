import { FeatureFlags } from "frontend-base/src/ui/admin/FeatureFlags/FeatureFlags";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("feature-flags") };

export default function FeatureFlagsPage() {
  return <FeatureFlags />;
}
