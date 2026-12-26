import { PromptManagement } from "frontend-base/src/ui/admin/PromptManagement/PromptManagement";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("prompts");

export const metadata: Metadata = { title };

export default function PromptsPage() {
  return (
    <SectionPage title={title}>
      <PromptManagement />
    </SectionPage>
  );
}
