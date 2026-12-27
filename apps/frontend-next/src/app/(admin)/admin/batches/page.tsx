import { BatchOperations } from "frontend-base/src/ui/admin/BatchOperations/BatchOperations";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("batches") };

export default function BatchesPage() {
  return <BatchOperations />;
}
