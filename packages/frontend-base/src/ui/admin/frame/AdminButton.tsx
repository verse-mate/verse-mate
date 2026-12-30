import type { ButtonHTMLAttributes, MouseEvent } from "react";
import { Button } from "../../Button/Button";
import styles from "./parts.module.css";

export interface AdminButtonProps
  extends Omit<
    ButtonHTMLAttributes<HTMLButtonElement>,
    "disabled" | "children"
  > {
  kind?: "quiet" | "main" | "danger" | "link";
  off?: boolean;
  children: React.ReactNode;
}

export function AdminButton({
  kind = "quiet",
  off,
  onClick,
  className = "",
  ...props
}: AdminButtonProps) {
  const act = (event: MouseEvent<HTMLButtonElement>) => {
    if (off) event.preventDefault();
    else onClick?.(event);
  };

  return (
    <Button
      {...props}
      variant={kind === "main" ? "contained" : "outlined"}
      className={`${styles.button} ${styles[kind] ?? ""} ${className}`}
      aria-disabled={off || undefined}
      onClick={act}
    />
  );
}
