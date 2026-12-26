import "frontend-base/styles/admin.css";
import { AdminGuard } from "frontend-base/src/ui/AdminGuard/AdminGuard";
import { AdminFrame } from "frontend-base/src/ui/admin/frame/AdminFrame";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: { template: "%s · VerseMate Admin", default: "VerseMate Admin" },
};

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <AdminGuard>
      <AdminFrame>{children}</AdminFrame>
    </AdminGuard>
  );
}
