import { Explanations } from "frontend-base/src/ui/admin/Explanations/Explanations";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("explanations") };

export default function ExplanationsPage() {
  return <Explanations />;
}
