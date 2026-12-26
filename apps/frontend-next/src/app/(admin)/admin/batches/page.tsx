import { BatchOperations } from "frontend-base/src/ui/admin/BatchOperations/BatchOperations";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("batches");

export const metadata: Metadata = { title };

export default function BatchesPage() {
  return (
    <SectionPage title={title}>
      <BatchOperations />
    </SectionPage>
  );
}
