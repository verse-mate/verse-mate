import { readFileSync } from "node:fs";
import path from "node:path";

/** One verse and a Greek or Hebrew word (Strong's number, G0026 / H1254) used in it. */
export type OriginalWordVerse = {
  strongs: string;
  book_id: number;
  chapter_number: number;
  verse_number: number;
};

/** Strong's numbers as the lemmas table keys them: a letter and four digits. */
export const padStrongs = (raw: string) => {
  const m = raw
    .trim()
    .toUpperCase()
    .match(/^([GH])0*(\d{1,4})$/);
  if (!m) throw new Error(`not a Strong's number: ${raw}`);
  return `${m[1]}${m[2].padStart(4, "0")}`;
};

/**
 * Every (verse, Strong's number) pair of the KJV with Strong's numbers (CrossWire, see
 * kjv-strongs.tsv's README). English Bibles number verses alike, so the pairs place a Greek or
 * Hebrew word in any English version.
 */
export function loadKjvWordIndex(
  file = path.join(import.meta.dir, "kjv-strongs.tsv"),
): OriginalWordVerse[] {
  const rows: OriginalWordVerse[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const [book, chapter, verse, numbers] = line.split("\t");
    for (const number of (numbers ?? "").split(" ")) {
      if (!number) continue;
      rows.push({
        strongs: padStrongs(number),
        book_id: Number(book),
        chapter_number: Number(chapter),
        verse_number: Number(verse),
      });
    }
  }
  return rows;
}

/** A Greek or Hebrew word and the English the KJV translates it with, most frequent first. */
export type OriginalWordRendering = { strongs: string; kjv_words: string[] };

export function loadKjvRenderings(
  file = path.join(import.meta.dir, "kjv-words.tsv"),
): OriginalWordRendering[] {
  const rows: OriginalWordRendering[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const [number, ...fields] = line.split("\t");
    rows.push({
      strongs: padStrongs(number),
      kjv_words: fields.map((f) => f.slice(0, f.lastIndexOf("="))),
    });
  }
  return rows;
}
