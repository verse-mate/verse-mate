import { Explanations } from "frontend-base/src/ui/admin/Explanations/Explanations";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("explanations");

export const metadata: Metadata = { title };

export default function ExplanationsPage() {
  return (
    <SectionPage title={title}>
      <Explanations />
    </SectionPage>
  );
}
