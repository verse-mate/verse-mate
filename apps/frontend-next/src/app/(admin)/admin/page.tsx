import { FIRST_ADDRESS } from "frontend-base/src/ui/admin/frame/sections";
import { redirect } from "next/navigation";

export default function AdminPage() {
  redirect(FIRST_ADDRESS);
}
