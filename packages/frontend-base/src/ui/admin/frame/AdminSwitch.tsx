import { useId } from "react";
import { Switch } from "../../Switch/Switch";
import styles from "./parts.module.css";

export interface AdminSwitchProps {
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
}

export function AdminSwitch({ label, on, onChange }: AdminSwitchProps) {
  return (
    <div className={styles.switch}>
      <Switch
        id={useId()}
        checked={on}
        onChange={(event) => onChange(event.target.checked)}
      >
        {label}
      </Switch>
    </div>
  );
}
