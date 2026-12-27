import type { InputHTMLAttributes, ReactNode } from "react";

import styles from "./Switch.module.css";

export interface SwitchProps {
  id: string;
  children?: ReactNode;
  disabled?: boolean;
  checked?: boolean;
  onChange?: InputHTMLAttributes<HTMLInputElement>["onChange"];
  "aria-describedby"?: string;
  "aria-disabled"?: boolean;
}

export function Switch({
  onChange,
  id,
  children,
  disabled,
  checked,
  ...aria
}: SwitchProps) {
  return (
    <label className={styles.container} htmlFor={id} aria-disabled={disabled}>
      <div className={styles.switchWrapper}>
        <input
          onChange={onChange}
          type="checkbox"
          role="switch"
          aria-checked={Boolean(checked)}
          className={styles.checkbox}
          disabled={disabled}
          checked={checked}
          id={id}
          {...aria}
        />
        <div className={styles.slider} />
        <div className={styles.circle} />
      </div>
      {children}
    </label>
  );
}
