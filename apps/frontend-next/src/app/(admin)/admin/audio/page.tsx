import { AudioManagement } from "frontend-base/src/ui/admin/AudioManagement/AudioManagement";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("audio") };

export default function AudioPage() {
  return <AudioManagement />;
}
