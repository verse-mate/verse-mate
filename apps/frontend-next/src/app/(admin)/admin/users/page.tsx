import { UserManagement } from "frontend-base/src/ui/admin/UserManagement/UserManagement";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("users");

export const metadata: Metadata = { title };

export default function UsersPage() {
  return (
    <SectionPage title={title}>
      <UserManagement />
    </SectionPage>
  );
}
