import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Field } from "../frame/Field";
import { languageOf } from "./batches";
import { type Language, getLanguages } from "./batchesAdminApi";

export const useLanguages = () => {
  const languages = useQuery({
    queryKey: ["admin-batch-languages"],
    queryFn: getLanguages,
  });
  const english = languages.data?.find(({ language_code }) =>
    /^en\b/.test(language_code),
  );
  return { ...languages, english: english?.language_code ?? "" };
};

export const optionOf = ({ language_code, name, native_name }: Language) => ({
  key: language_code,
  value: `${name} (${native_name})`,
});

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
