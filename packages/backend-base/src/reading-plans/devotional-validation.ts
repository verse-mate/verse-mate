export type DevotionalSegment = {
  book_id: number;
  chapter_start: number;
  chapter_end: number;
  verse_start?: number;
  verse_end?: number;
};

export type DevotionalInput = {
  text: string;
  day: { segments: DevotionalSegment[] };
  books: ReadonlyMap<string, number>;
  verseCounts: ReadonlyMap<string, number>;
};

const MIN_WORDS = 300;
const MAX_WORDS = 500;
const MIN_PARAGRAPHS = 3;
const MAX_PARAGRAPHS = 5;
const MAX_TITLE_LENGTH = 60;
const MAX_PRAYER_SENTENCES = 3;
const BOOK_ALIASES: Record<string, string> = { Psalm: "Psalms" };
const QUOTATION_MARK = /["“”‘«»„]|(^|[\s(])'/m;
const BLOCK_MARKUP = /^\s{0,3}(#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/m;
const INLINE_MARKUP = /[*_`<>[\]]|https?:\/\//;
const PARENTHESIS_WITH_NUMBER = /\(([^()]*\d[^()]*)\)/g;

type Reference = {
  label: string;
  bookId: number;
  chapter: number;
  verseStart?: number;
  verseEnd?: number;
};

function escapeRegExp(text: string) {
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

function proseReferences(text: string, ids: ReadonlyMap<string, number>) {
  const mention = new RegExp(
    `\\b(${bookPattern(ids)})\\s+(\\d+)(?::(\\d+)(?:[-–](\\d+))?)?`,
    "g",
  );
  const prose = text.replace(PARENTHESIS_WITH_NUMBER, " ");
  return [...prose.matchAll(mention)]
    .map((match) => toReference(match, ids))
    .filter((reference): reference is Reference => reference !== undefined);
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
  return text.split(/(?<=[.!?])\s+/).filter((s) => s.trim()).length;
}

export function validateDevotional({
  text,
  day,
  books,
  verseCounts,
}: DevotionalInput): string[] {
  const problems: string[] = [];
  const blocks = text
    .trim()
    .split(/\n\s*\n/)
    .map((block) => block.trim());
  const [heading, ...rest] = blocks;
  const prayerBlock = rest.at(-1) ?? "";
  const hasPrayer = prayerBlock.startsWith(">");
  const paragraphs = hasPrayer ? rest.slice(0, -1) : rest;
  const prayer = hasPrayer ? prayerBlock.replace(/^>\s?/gm, "").trim() : "";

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
    INLINE_MARKUP.test(prayer)
  )
    problems.push("has Markdown other than the title and the prayer");

  if (!prayer) problems.push("does not end with a > prayer");
  else {
    const count = sentences(prayer);
    if (count > MAX_PRAYER_SENTENCES)
      problems.push(
        `prayer has ${count} sentences, more than ${MAX_PRAYER_SENTENCES}`,
      );
  }

  const words = [...paragraphs, prayer]
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
  if (words < MIN_WORDS || words > MAX_WORDS)
    problems.push(`has ${words} words, not ${MIN_WORDS} to ${MAX_WORDS}`);

  if (QUOTATION_MARK.test(text)) problems.push("contains a quotation mark");

  const ids = bookIds(books);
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
