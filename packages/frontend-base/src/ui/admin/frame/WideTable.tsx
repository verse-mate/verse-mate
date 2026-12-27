import type { FocusEvent, ReactNode } from "react";
import styles from "./parts.module.css";

const showWhole = ({ target }: FocusEvent) => {
  if (target.matches(":focus-visible"))
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
};

export const WideTable = ({ children }: { children: ReactNode }) => (
  <div className={styles.scroller} onFocus={showWhole}>
    <table className={styles.table}>{children}</table>
  </div>
);
