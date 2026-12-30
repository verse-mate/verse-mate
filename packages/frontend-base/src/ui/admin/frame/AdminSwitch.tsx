import { useId } from "react";
import { Switch } from "../../Switch/Switch";
import styles from "./parts.module.css";

export interface AdminSwitchProps {
  label: string;
  effect: string;
  about?: string;
  on: boolean;
  off?: boolean;
  onChange: (on: boolean) => void;
}

export function AdminSwitch({
  label,
  effect,
  about = "",
  on,
  off,
  onChange,
}: AdminSwitchProps) {
  const id = useId();
  return (
    <div className={styles.switch}>
      <Switch
        id={id}
        checked={on}
        aria-disabled={off || undefined}
        aria-describedby={`${about} ${id}effect`.trim()}
        onChange={(event) => off || onChange(event.target.checked)}
      >
        {label}
      </Switch>
      <p id={`${id}effect`} hidden>
        {effect}
      </p>
    </div>
  );
}
