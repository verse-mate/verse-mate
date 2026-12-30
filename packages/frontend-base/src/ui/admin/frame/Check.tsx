import styles from "./parts.module.css";

export interface CheckProps {
  label: string;
  on: boolean;
  off?: boolean;
  onChange: (on: boolean) => void;
}

export const Check = ({ label, on, off, onChange }: CheckProps) => (
  <label className={styles.check}>
    <input
      type="checkbox"
      checked={on}
      aria-disabled={off || undefined}
      onChange={({ target }) => off || onChange(target.checked)}
    />
    {label}
  </label>
);
