import { FeatureFlags } from "frontend-base/src/ui/admin/FeatureFlags/FeatureFlags";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("feature-flags");

export const metadata: Metadata = { title };

export default function FeatureFlagsPage() {
  return (
    <SectionPage title={title}>
      <FeatureFlags />
    </SectionPage>
  );
}
