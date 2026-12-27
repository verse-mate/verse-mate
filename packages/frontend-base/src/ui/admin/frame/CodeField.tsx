import { useState } from "react";
import { Field } from "./Field";

export const languageOf = (written: string) => {
  try {
    const [code] = Intl.getCanonicalLocales(written.trim());
    const names = new Intl.DisplayNames(["en"], {
      type: "language",
      fallback: "none",
    });
    const name = code && names.of(code);
    return name ? { code, name } : null;
  } catch {
    return null;
  }
};

export interface CodeFieldProps {
  label: string;
  hint: string;
  code: string;
  onChange: (code: string) => void;
}

export const CodeField = ({ label, hint, code, onChange }: CodeFieldProps) => {
  const [left, setLeft] = useState(false);
  const language = languageOf(code);
  const unknown = left && code.trim() !== "" && !language;

  return (
    <Field
      label={label}
      hint={language?.name ?? hint}
      error={unknown ? "No language has this code." : null}
    >
      <input
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        value={code}
        onBlur={() => setLeft(true)}
        onChange={({ target }) => {
          setLeft(false);
          onChange(target.value);
        }}
      />
    </Field>
  );
};
