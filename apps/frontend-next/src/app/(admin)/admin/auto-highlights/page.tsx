import { AutoHighlights } from "frontend-base/src/ui/admin/AutoHighlights/AutoHighlights";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("auto-highlights") };

export default function AutoHighlightsPage() {
  return <AutoHighlights />;
}
