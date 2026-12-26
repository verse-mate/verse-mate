import { Notifications } from "frontend-base/src/ui/admin/Notifications/Notifications";
import { SectionPage } from "frontend-base/src/ui/admin/frame/SectionPage";
import { nameOf } from "frontend-base/src/ui/admin/frame/sections";
import type { Metadata } from "next";

const title = nameOf("notifications");

export const metadata: Metadata = { title };

export default function NotificationsPage() {
  return (
    <SectionPage title={title}>
      <Notifications />
    </SectionPage>
  );
}
