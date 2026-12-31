export type DevotionalSegment = {
  book_id: number;
  chapter_start: number;
  chapter_end: number;
  verse_start?: number;
  verse_end?: number;
};

export type DevotionalRules = {
  maxWords: number;
  otherQuotationMark: RegExp;
  bibleVersion: RegExp;
  questionOpening: string;
};

export type DevotionalInput = {
  text: string;
  day: { segments: DevotionalSegment[] };
  books: ReadonlyMap<string, number>;
  verseCounts: ReadonlyMap<string, number>;
  rules?: DevotionalRules;
};

const MIN_WORDS = 150;
const MIN_PARAGRAPHS = 3;
const MAX_PARAGRAPHS = 5;
const MAX_TITLE_LENGTH = 60;
const MAX_QUOTED_WORDS = 12;
const MAX_QUOTES = 3;
const BOOK_ALIASES: Record<string, string> = { Psalm: "Psalms" };
const DOUBLE_QUOTED = /"([^"\n]*)"|“([^”\n]*)”/g;
const DOUBLE_QUOTATION_MARK = /["“”]/;
export const ENGLISH_BIBLE_VERSION =
  /\b(NASB(?:1995)?|N?KJV|ESV|NIV|NLT|CSB|HCSB|N?RSV|ASV|LSB|BSB|NET|AMP|MSG|King James(?: Version)?|(?:New )?(?:International|English Standard|American Standard|Revised Standard|Legacy Standard|Christian Standard|Berean Standard|Living) (?:Version|Bible|Translation))\b/;
const BLOCK_MARKUP = /^\s{0,3}(#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/m;
const INLINE_MARKUP = /[*_`<>[\]]|https?:\/\/|www\./;
const PARENTHESIS_WITH_NUMBER = /\(([^()]*\d[^()]*)\)/g;

const ENGLISH: DevotionalRules = {
  maxWords: 250,
  otherQuotationMark: /[‘«»„]|(^|[\s(])'/m,
  bibleVersion: ENGLISH_BIBLE_VERSION,
  questionOpening: "",
};

export type Reference = {
  label: string;
  bookId: number;
  chapter: number;
  verseStart?: number;
  verseEnd?: number;
};

export function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function bookIds(books: ReadonlyMap<string, number>) {
  const ids = new Map(books);
  for (const [alias, name] of Object.entries(BOOK_ALIASES)) {
    const id = books.get(name);
    if (id !== undefined) ids.set(alias, id);
  }
  return ids;
}

function bookPattern(ids: ReadonlyMap<string, number>) {
  return [...ids.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
}

function toReference(
  match: RegExpMatchArray,
  ids: ReadonlyMap<string, number>,
): Reference | undefined {
  const bookId = ids.get(match[1]);
  if (bookId === undefined) return undefined;
  return {
    label: match[0].trim(),
    bookId,
    chapter: Number(match[2]),
    verseStart: match[3] ? Number(match[3]) : undefined,
    verseEnd: match[4] ? Number(match[4]) : undefined,
  };
}

function citedReferences(text: string, ids: ReadonlyMap<string, number>) {
  const citation = new RegExp(
    `^(${bookPattern(ids)}) (\\d+):(\\d+)(?:[-–](\\d+))?$`,
  );
  const references: Reference[] = [];
  const malformed: string[] = [];
  for (const group of text.matchAll(PARENTHESIS_WITH_NUMBER))
    for (const part of group[1].split(";").map((p) => p.trim())) {
      const match = part.match(citation);
      const reference = match ? toReference(match, ids) : undefined;
      if (reference) references.push(reference);
      else malformed.push(part);
    }
  return { references, malformed };
}

const mentionOf = (ids: ReadonlyMap<string, number>) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}_])(${bookPattern(ids)})\\s+(\\d+)(?::(\\d+)(?:[-–](\\d+))?)?`,
    "gu",
  );

export const withoutReferences = (
  text: string,
  books: ReadonlyMap<string, number>,
) =>
  text
    .replace(PARENTHESIS_WITH_NUMBER, " ")
    .replace(mentionOf(bookIds(books)), " ");

function proseReferences(text: string, ids: ReadonlyMap<string, number>) {
  const prose = text.replace(PARENTHESIS_WITH_NUMBER, " ");
  return [...prose.matchAll(mentionOf(ids))]
    .map((match) => toReference(match, ids))
    .filter((reference): reference is Reference => reference !== undefined);
}

export function referencesIn(
  text: string,
  books: ReadonlyMap<string, number>,
): Reference[] {
  const ids = bookIds(books);
  return [
    ...citedReferences(text, ids).references,
    ...proseReferences(text, ids),
  ];
}

function exists(
  reference: Reference,
  verseCounts: ReadonlyMap<string, number>,
) {
  const lastVerse = verseCounts.get(`${reference.bookId}:${reference.chapter}`);
  if (lastVerse === undefined) return false;
  const { verseStart, verseEnd } = reference;
  if (verseStart !== undefined && (verseStart < 1 || verseStart > lastVerse))
    return false;
  if (
    verseEnd !== undefined &&
    (verseEnd > lastVerse || verseEnd < (verseStart ?? 1))
  )
    return false;
  return true;
}

function position(chapter: number, verse: number) {
  return chapter * 1000 + verse;
}

function insideSegment(reference: Reference, segment: DevotionalSegment) {
  if (reference.bookId !== segment.book_id) return false;
  const start = position(segment.chapter_start, segment.verse_start ?? 0);
  const end = position(segment.chapter_end, segment.verse_end ?? 999);
  const first = position(reference.chapter, reference.verseStart ?? 0);
  const last = position(
    reference.chapter,
    reference.verseEnd ?? reference.verseStart ?? 999,
  );
  return first <= end && last >= start;
}

function sentences(text: string) {
  return text
    .split(/(?<=[.!?]["”]?)\s+(?![(\p{Ll}])(?=[^"]*(?:"[^"]*"[^"]*)*$)/u)
    .filter((sentence) => sentence.trim());
}

export const withoutQuotes = (text: string) => text.replace(DOUBLE_QUOTED, " ");

export function quotedPhrases(
  text: string,
  books: ReadonlyMap<string, number>,
) {
  return text.split(/\n\s*\n/).flatMap((block) =>
    sentences(block).flatMap((sentence) => {
      const verses = referencesIn(sentence, books).filter(
        (reference) => reference.verseStart !== undefined,
      );
      return [...sentence.matchAll(DOUBLE_QUOTED)].map((match) => ({
        phrase: match[1] ?? match[2],
        verses,
      }));
    }),
  );
}

function quoteProblems(blocks: string[], ids: ReadonlyMap<string, number>) {
  const problems: string[] = [];
  let count = 0;
  for (const block of blocks)
    for (const sentence of sentences(block)) {
      const phrases = [...sentence.matchAll(DOUBLE_QUOTED)].map(
        (match) => match[1] ?? match[2],
      );
      if (DOUBLE_QUOTATION_MARK.test(sentence.replace(DOUBLE_QUOTED, "")))
        problems.push("has an unpaired quotation mark");
      if (phrases.length === 0) continue;
      count += phrases.length;
      const cites =
        citedReferences(sentence, ids).references.length > 0 ||
        proseReferences(sentence, ids).some(
          (reference) => reference.verseStart !== undefined,
        );
      for (const phrase of phrases) {
        if (phrase.split(/\s+/).filter(Boolean).length > MAX_QUOTED_WORDS)
          problems.push(
            `quotes "${phrase}", longer than ${MAX_QUOTED_WORDS} words`,
          );
        if (!cites)
          problems.push(
            `quotes "${phrase}" in a sentence that cites no reference`,
          );
      }
    }
  if (count > MAX_QUOTES)
    problems.push(`quotes ${count} phrases, more than ${MAX_QUOTES}`);
  return problems;
}

export function validateDevotional({
  text,
  day,
  books,
  verseCounts,
  rules = ENGLISH,
}: DevotionalInput): string[] {
  const problems: string[] = [];
  const blocks = text
    .trim()
    .split(/\n\s*\n/)
    .map((block) => block.trim());
  const [heading, ...rest] = blocks;
  const lastBlock = rest.at(-1) ?? "";
  const hasMeditation = lastBlock.startsWith(">");
  const paragraphs = hasMeditation ? rest.slice(0, -1) : rest;
  const meditation = hasMeditation
    ? lastBlock.replace(/^>\s?/gm, "").trim()
    : "";

  if (heading && DOUBLE_QUOTATION_MARK.test(heading))
    problems.push("has a quotation in the title");
  if (!heading?.startsWith("# "))
    problems.push("starts without a # title line");
  else if (heading.slice(2).trim().length > MAX_TITLE_LENGTH)
    problems.push(`title is longer than ${MAX_TITLE_LENGTH} characters`);

  if (paragraphs.length < MIN_PARAGRAPHS || paragraphs.length > MAX_PARAGRAPHS)
    problems.push(
      `has ${paragraphs.length} paragraphs, not ${MIN_PARAGRAPHS} to ${MAX_PARAGRAPHS}`,
    );
  if (
    paragraphs.some((p) => BLOCK_MARKUP.test(p) || INLINE_MARKUP.test(p)) ||
    INLINE_MARKUP.test(meditation) ||
    INLINE_MARKUP.test(heading ?? "")
  )
    problems.push("has Markdown other than the title and the Meditation");

  if (!meditation) problems.push("does not end with a > Meditation question");
  else if (!meditation.endsWith("?") || sentences(meditation).length !== 1)
    problems.push("Meditation is not one question ending in ?");
  else if (!meditation.startsWith(rules.questionOpening))
    problems.push(`Meditation does not open with ${rules.questionOpening}`);

  const words = paragraphs.join(" ").split(/\s+/).filter(Boolean).length;
  if (words < MIN_WORDS || words > rules.maxWords)
    problems.push(`has ${words} words, not ${MIN_WORDS} to ${rules.maxWords}`);

  const ids = bookIds(books);
  if (rules.otherQuotationMark.test(text))
    problems.push(
      "contains a quotation mark other than double quotation marks",
    );
  problems.push(...quoteProblems([...paragraphs, meditation], ids));
  const version = text.match(rules.bibleVersion);
  if (version) problems.push(`names a Bible version (${version[0]})`);

  const cited = citedReferences(text, ids);
  for (const part of cited.malformed)
    problems.push(`cites (${part}), not in the form Book C:V or Book C:V-V`);
  const references = [...cited.references, ...proseReferences(text, ids)];
  for (const reference of references)
    if (!exists(reference, verseCounts))
      problems.push(`cites ${reference.label}, which does not exist`);
  if (
    !references.some((reference) =>
      day.segments.some((segment) => insideSegment(reference, segment)),
    )
  )
    problems.push("cites nothing inside the day's passages");

  return problems;
}
