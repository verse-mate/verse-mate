import { AudioManagement } from "frontend-base/src/ui/admin/AudioManagement/AudioManagement";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("audio");

export const metadata: Metadata = { title };

export default function AudioPage() {
  return (
    <SectionPage title={title}>
      <AudioManagement />
    </SectionPage>
  );
}
