import type { ReactNode } from "react";
import styles from "./moderation.module.css";

export function Quote({
  language,
  children,
}: { language: string | null; children: ReactNode }) {
  return (
    <blockquote className={styles.quote} lang={language ?? undefined}>
      <p>{children}</p>
    </blockquote>
  );
}
