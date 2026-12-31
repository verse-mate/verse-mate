import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  loadQuotedBible,
  loadTranslatedDevotionals,
} from "database/data/reading-plans/translations/load";
import { quotedPhrases } from "./devotional-validation";
import {
  BIBLE_FILE_LEFTOVER,
  booksIn,
  verseKeys,
} from "./translated-devotional";

const VERSE = /^(\S+) (\d+):(\d+) (.*)$/;

const BOOK_CODES =
  "GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SOL ISA JER LAM EZE DAN HOS JOE AMO OBA JON MIC NAH HAB ZEP HAG ZEC MAL MAT MAR LUK JOH ACT ROM 1CO 2CO GAL EPH PHI COL 1TH 2TH 1TI 2TI TIT PHM HEB JAM 1PE 2PE 1JO 2JO 3JO JUD REV".split(
    " ",
  );

export function versesOf(file: string) {
  const verses = new Map<string, string>();
  for (const line of file.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const [, code, chapter, verse, text] = line.match(VERSE) ?? [];
    const book = BOOK_CODES.indexOf(code) + 1;
    if (book > 0)
      verses.set(
        `${book}:${chapter}:${verse}`,
        text.split(BIBLE_FILE_LEFTOVER)[0].trim(),
      );
  }
  return verses;
}

function keep(language: string, bibleFile: string) {
  const bible = loadQuotedBible(language);
  const content = readFileSync(bibleFile);
  if (createHash("sha256").update(content).digest("hex") !== bible.sha256)
    throw new Error(`${bibleFile} is not the pinned ${bible.file}`);
  const verses = versesOf(content.toString("utf8"));
  const books = booksIn(language);
  const quoted = new Set(
    loadTranslatedDevotionals(language).flatMap(({ days }) =>
      Object.values(days).flatMap(({ text }) =>
        quotedPhrases(text, books).flatMap((quote) =>
          quote.verses.flatMap(verseKeys),
        ),
      ),
    ),
  );
  const kept = [...verses].filter(([key]) => quoted.has(key));
  const target = path.join(
    path.dirname(
      Bun.resolveSync(
        "database/data/reading-plans/translations/load",
        import.meta.dir,
      ),
    ),
    language,
    "bible.json",
  );
  writeFileSync(
    target,
    `${JSON.stringify({ ...bible, verses: Object.fromEntries(kept) }, null, 2)}\n`,
  );
  console.log(`${kept.length} quoted verses kept in ${target}`);
}

if (import.meta.main) {
  const [language, bibleFile] = process.argv.slice(2);
  if (!language || !bibleFile)
    throw new Error("usage: plans:keep-verses <language> <pinned Bible file>");
  keep(language, bibleFile);
}
