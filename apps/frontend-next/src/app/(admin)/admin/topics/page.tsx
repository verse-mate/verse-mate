import { TopicsAdmin } from "frontend-base/src/ui/admin/Topics/TopicsAdmin";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("topics");

export const metadata: Metadata = { title };

export default function TopicsPage() {
  return (
    <SectionPage title={title}>
      <TopicsAdmin />
    </SectionPage>
  );
}
