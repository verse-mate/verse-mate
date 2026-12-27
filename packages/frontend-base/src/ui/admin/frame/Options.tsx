import { Field } from "./Field";

export interface Option {
  key: string;
  value: string;
}

export interface OptionsProps {
  label: string;
  hint?: string;
  error?: string | null;
  className?: string;
  options: Option[];
  value: string;
  off?: boolean;
  onChange: (key: string) => void;
}

export const Options = ({
  label,
  hint,
  error,
  className,
  options,
  value,
  off,
  onChange,
}: OptionsProps) => (
  <Field label={label} hint={hint} error={error} className={className}>
    <select
      value={value}
      aria-disabled={off || undefined}
      onChange={({ target }) => off || onChange(target.value)}
    >
      {options.map((option) => (
        <option key={option.key} value={option.key}>
          {option.value}
        </option>
      ))}
    </select>
  </Field>
);
