import { PromptManagement } from "frontend-base/src/ui/admin/PromptManagement/PromptManagement";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("prompts") };

export default function PromptsPage() {
  return <PromptManagement />;
}
