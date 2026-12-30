import { TopicsAdmin } from "frontend-base/src/ui/admin/Topics/TopicsAdmin";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("topics") };

export default function TopicsPage() {
  return <TopicsAdmin />;
}
