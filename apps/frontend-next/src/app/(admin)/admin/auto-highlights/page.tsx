import { AutoHighlights } from "frontend-base/src/ui/admin/AutoHighlights/AutoHighlights";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("auto-highlights");

export const metadata: Metadata = { title };

export default function AutoHighlightsPage() {
  return (
    <SectionPage title={title}>
      <AutoHighlights />
    </SectionPage>
  );
}
