import styles from "./frame.module.css";

export function Logo() {
  return (
    <img
      className={styles.logo}
      src="/assets/logo/regular-logo.png"
      alt="VerseMate"
      width={82}
      height={22}
    />
  );
}
