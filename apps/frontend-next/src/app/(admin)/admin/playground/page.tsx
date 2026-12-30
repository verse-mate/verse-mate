import { Playground } from "frontend-base/src/ui/admin/Playground/Playground";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("playground") };

export default function PlaygroundPage() {
  return <Playground />;
}
