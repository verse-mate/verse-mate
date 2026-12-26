import { type ReactElement, cloneElement, useId } from "react";
import styles from "./parts.module.css";

export interface FieldProps {
  label: string;
  hint?: string;
  error?: string | null;
  about?: string;
  className?: string;
  children: ReactElement;
}

export function Field({
  label,
  hint,
  error,
  about,
  className = "",
  children,
}: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}hint` : null;
  const errorId = error ? `${id}error` : null;

  return (
    <div className={`${styles.field} ${className}`}>
      <label>
        <span>{label}</span>
        {cloneElement(children, {
          "aria-describedby":
            [about, hintId, errorId].filter(Boolean).join(" ") || undefined,
          "aria-invalid": error ? true : undefined,
        })}
      </label>
      {hintId ? (
        <p id={hintId} className={styles.note}>
          {hint}
        </p>
      ) : null}
      {errorId ? (
        <p id={errorId} role="alert" className={styles.fieldError}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
