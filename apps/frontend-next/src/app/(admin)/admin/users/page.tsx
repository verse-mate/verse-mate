import { UserManagement } from "frontend-base/src/ui/admin/UserManagement/UserManagement";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("users") };

export default function UsersPage() {
  return <UserManagement />;
}
