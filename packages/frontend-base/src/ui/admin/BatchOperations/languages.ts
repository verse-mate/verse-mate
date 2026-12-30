import { useQuery } from "@tanstack/react-query";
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
