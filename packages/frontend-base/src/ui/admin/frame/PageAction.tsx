import type { LucideIcon } from "lucide-react";
import { AdminButton } from "./AdminButton";
import styles from "./parts.module.css";

export interface PageActionProps {
  label: string;
  Icon: LucideIcon;
  off?: boolean;
  onClick: () => void;
}

export function PageAction({ label, Icon, off, onClick }: PageActionProps) {
  return (
    <AdminButton className={styles.pageAction} off={off} onClick={onClick}>
      <Icon strokeWidth={1.75} aria-hidden />
      <span>{label}</span>
    </AdminButton>
  );
}
