export type Passage = {
  book_name: string;
  chapter_start: number;
  verse_start: number | null;
  chapter_end: number;
  verse_end: number | null;
};

const singular = (bookName: string) =>
  bookName === "Psalms" ? "Psalm" : bookName;

export function passageLabel(passage: Passage): string {
  const { book_name, chapter_start, verse_start, chapter_end, verse_end } =
    passage;
  if (verse_start !== null && verse_end !== null) {
    const end =
      chapter_end === chapter_start
        ? verse_end === verse_start
          ? ""
          : `-${verse_end}`
        : `-${chapter_end}:${verse_end}`;
    return `${singular(book_name)} ${chapter_start}:${verse_start}${end}`;
  }
  if (chapter_start === chapter_end) {
    return `${singular(book_name)} ${chapter_start}`;
  }
  return `${book_name} ${chapter_start}-${chapter_end}`;
}
