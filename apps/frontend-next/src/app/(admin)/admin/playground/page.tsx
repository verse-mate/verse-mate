import { Playground } from "frontend-base/src/ui/admin/Playground/Playground";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("playground");

export const metadata: Metadata = { title };

export default function PlaygroundPage() {
  return (
    <SectionPage title={title}>
      <Playground />
    </SectionPage>
  );
}
