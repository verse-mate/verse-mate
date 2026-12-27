import { testaments } from "../../../utils/testaments";

export const chaptersOf = (book: string) =>
  Array.from(
    { length: testaments.find(({ n }) => n === book)?.c ?? 0 },
    (_, before) => before + 1,
  );
