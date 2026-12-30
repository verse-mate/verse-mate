import { Moderation } from "frontend-base/src/ui/admin/Moderation/Moderation";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: nameOf("moderation") };

export default function ModerationLayout({
  children,
}: { children: ReactNode }) {
  return (
    <>
      <Moderation />
      {children}
    </>
  );
}
