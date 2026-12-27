import { DailyVerses } from "frontend-base/src/ui/admin/DailyVerses/DailyVerses";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("daily-verses") };

export default function DailyVersesPage() {
  return <DailyVerses />;
}
