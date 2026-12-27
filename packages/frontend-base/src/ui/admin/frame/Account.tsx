import { useStaff } from "../../AdminGuard/AdminGuard";
import styles from "./frame.module.css";

const VERSEMATE = "https://app.versemate.org";

export function Account() {
  const staff = useStaff();
  const name =
    [staff?.firstName, staff?.lastName].filter(Boolean).join(" ") ||
    staff?.email ||
    "";

  return (
    <div className={styles.account}>
      <span className={styles.face} aria-hidden>
        {name[0]?.toUpperCase()}
      </span>
      <span className={styles.who}>
        {name}
        <a href={VERSEMATE}>Back to VerseMate</a>
      </span>
    </div>
  );
}
