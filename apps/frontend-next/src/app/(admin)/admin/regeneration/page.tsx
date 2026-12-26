import { ExplanationRegeneration } from "frontend-base/src/ui/admin/ExplanationRegeneration/ExplanationRegeneration";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("regeneration");

export const metadata: Metadata = { title };

export default function RegenerationPage() {
  return (
    <SectionPage title={title}>
      <ExplanationRegeneration />
    </SectionPage>
  );
}
