import { DailyVerses } from "frontend-base/src/ui/admin/DailyVerses/DailyVerses";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("daily-verses");

export const metadata: Metadata = { title };

export default function DailyVersesPage() {
  return (
    <SectionPage title={title}>
      <DailyVerses />
    </SectionPage>
  );
}
