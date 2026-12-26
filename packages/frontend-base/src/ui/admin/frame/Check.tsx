import styles from "./parts.module.css";

export interface CheckProps {
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
}

export const Check = ({ label, on, onChange }: CheckProps) => (
  <label className={styles.check}>
    <input
      type="checkbox"
      checked={on}
      onChange={({ target }) => onChange(target.checked)}
    />
    {label}
  </label>
);
