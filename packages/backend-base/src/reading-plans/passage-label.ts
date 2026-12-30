import { PLAN_LANGUAGES, PSALMS } from "./plan-language";

export type Passage = {
  book_id: number;
  book_name: string;
  chapter_start: number;
  verse_start: number | null;
  chapter_end: number;
  verse_end: number | null;
};

function bookName({ book_id, book_name }: Passage, language?: string) {
  const names = language ? PLAN_LANGUAGES[language] : undefined;
  return {
    whole: names?.books[book_id - 1] ?? book_name,
    one: book_id === PSALMS ? names?.psalm ?? "Psalm" : undefined,
  };
}

export function passageLabel(passage: Passage, language?: string): string {
  const { chapter_start, verse_start, chapter_end, verse_end } = passage;
  const { whole, one = whole } = bookName(passage, language);
  if (verse_start !== null && verse_end !== null) {
    const end =
      chapter_end === chapter_start
        ? verse_end === verse_start
          ? ""
          : `-${verse_end}`
        : `-${chapter_end}:${verse_end}`;
    return `${one} ${chapter_start}:${verse_start}${end}`;
  }
  return chapter_start === chapter_end
    ? `${one} ${chapter_start}`
    : `${whole} ${chapter_start}-${chapter_end}`;
}

export function passagesTitle(passages: Passage[], language?: string): string {
  const joined: Passage[] = [];
  for (const passage of passages) {
    const last = joined.at(-1);
    if (
      last &&
      last.book_id === passage.book_id &&
      last.verse_start === null &&
      passage.verse_start === null &&
      passage.chapter_start === last.chapter_end + 1
    )
      joined[joined.length - 1] = {
        ...last,
        chapter_end: passage.chapter_end,
      };
    else joined.push(passage);
  }
  return joined.map((passage) => passageLabel(passage, language)).join(", ");
}

export const dayTitle = (
  title: string,
  passages: Passage[],
  language: string,
) =>
  title === passagesTitle(passages) ? passagesTitle(passages, language) : title;
