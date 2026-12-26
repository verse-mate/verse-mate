import { Notifications } from "frontend-base/src/ui/admin/Notifications/Notifications";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

export const metadata: Metadata = { title: nameOf("notifications") };

export default function NotificationsPage() {
  return <Notifications />;
}
