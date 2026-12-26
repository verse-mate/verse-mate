import { ExplanationRegeneration } from "frontend-base/src/ui/admin/ExplanationRegeneration/ExplanationRegeneration";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("regeneration") };

export default function RegenerationPage() {
  return <ExplanationRegeneration />;
}
