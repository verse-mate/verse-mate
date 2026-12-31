import {
  type DevotionalRules,
  type DevotionalSegment,
  ENGLISH_BIBLE_VERSION,
  type Reference,
  escapeRegExp,
  quotedPhrases,
  referencesIn,
  validateDevotional,
  withoutQuotes,
  withoutReferences,
} from "./devotional-validation";
import { PLAN_LANGUAGES, PSALMS } from "./plan-language";

const LONGEST_CHAPTER = 176;

type Wording = { listed: string; chapterOrVerse: string };

type LanguageRules = DevotionalRules & Wording & { refusedWords: RegExp };

const ENGLISH_WORDING: Wording = {
  listed: "and|to|through",
  chapterOrVerse: "chapters?|verses?",
};

const SPANISH_BIBLES = [
  "[Rr]eina[- ][Vv]alera",
  "[Vv]alera (?:de )?\\d+",
  "RV[RAC]?[- ]?(?:\\d{4}|\\d{2})?",
  "NVI|NTV|LBLA|NBLA|NBLH|DHH|TLA|PDT|BTX",
  "[Nn]ueva [Vv]ersión [Ii]nternacional",
  "[Nn]ueva [Tt]raducción [Vv]iviente",
  "[Tt]raducción en [Ll]enguaje [Aa]ctual",
  "[Pp]alabra de Dios para [Tt]odos",
  "[Nn]ueva [Bb]iblia (?:[Ll]atinoamericana|de las [Aa]méricas)",
  "Dios Habla Hoy",
  "(?:[Ll]a|[Vv]ersión|[Bb]iblia) Dios habla hoy",
  "Español Sencillo",
  "[Bb]iblia (?:en español sencillo|de las [Aa]méricas|de [Jj]erusalén|del [Oo]so|[Tt]extual)",
].join("|");

const PORTUGUESE_BIBLES = [
  "[Aa]lmeida",
  "ARA|ARC|ACF|AEC|NAA|NVI|NVT|NTLH|BLH|NBV|TB10",
  "[Nn]ova [Vv]ersão (?:[Ii]nternacional|[Tt]ransformadora)",
  "[Nn]ova [Tt]radução na [Ll]inguagem de [Hh]oje",
  "[Rr]evista e (?:[Aa]tualizada|[Cc]orrigida)",
  "[Cc]orrigida [Ff]iel",
  "[Tt]radução [Bb]rasileira",
  "[Nn]ova [Bb]íblia [Vv]iva",
  "[Bb]íblia (?:[Ll]ivre|[Vv]iva|[Pp]ortuguesa [Mm]undial|na [Ll]inguagem de [Hh]oje|de [Jj]erusalém|[Aa]ve[- ][Mm]aria|do [Pp]eregrino|[Kk]ing [Jj]ames)",
  "King James",
].join("|");

const namesOf = (bibles: string) =>
  new RegExp(
    `${ENGLISH_BIBLE_VERSION.source}|(?<![\\p{L}\\p{N}])(?:${bibles})(?![\\p{L}\\p{N}])`,
    "u",
  );

export const DEVOTIONAL_LANGUAGES: Readonly<Record<string, LanguageRules>> = {
  es: {
    maxWords: 300,
    otherQuotationMark: /[‘’‚‛‹›«»„“”‟´″′＂']/,
    questionOpening: "¿",
    bibleVersion: namesOf(SPANISH_BIBLES),
    refusedWords:
      /(?<!\p{L})(usted|uds?\.|os|vos|vosotros|vosotras|vuestr[oa]s?)(?!\p{L})/iu,
    listed: "y|a|al|hasta",
    chapterOrVerse: "cap[ií]tulos?|vers[ií]culos?",
  },
  pt: {
    maxWords: 300,
    otherQuotationMark: /[‘‚‛‹›«»„“”‟´″′＂]|(?<!\p{L})['’]|['’](?!\p{L})/u,
    questionOpening: "",
    bibleVersion: namesOf(PORTUGUESE_BIBLES),
    refusedWords:
      /(?<!\p{L})(tu|te|ti|contigo|teus?|tuas?|vós|vos|convosco|voss[oa]s?)(?!\p{L})/iu,
    listed: "e|a|até",
    chapterOrVerse: "cap[ií]tulos?|vers[ií]culos?",
  },
};

export const BIBLE_FILE_LEFTOVER = /```|\bUSFM\b|aqui está a tradução/iu;

export type TranslatedDevotionalInput = {
  language: string;
  text: string;
  english: string;
  day: { segments: DevotionalSegment[] };
  englishBooks: ReadonlyMap<string, number>;
  verseCounts: ReadonlyMap<string, number>;
  quotedVerses: Readonly<Record<string, string>>;
};

export function booksIn(language: string): Map<string, number> {
  const { books, psalm } = PLAN_LANGUAGES[language];
  return new Map([
    ...books.map((name, index) => [name, index + 1] as const),
    [psalm, PSALMS],
  ]);
}

const passageKey = ({ bookId, chapter, verseStart, verseEnd }: Reference) =>
  [bookId, chapter, verseStart, verseEnd ?? verseStart].join(":");

const passagesOf = (
  text: string,
  books: ReadonlyMap<string, number>,
  { listed, chapterOrVerse }: Wording,
) => {
  const passages = new Map(
    referencesIn(text, books).map((reference) => [
      passageKey(reference),
      reference.label,
    ]),
  );
  const names = [...books.keys()].map(escapeRegExp).join("|");
  const numbers = [
    `(?:${names}) \\d+ (?:${listed}) (\\d+)`,
    `(?:${chapterOrVerse}) (\\d+)`,
  ];
  for (const pattern of numbers)
    for (const [label, number] of text.matchAll(
      new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}:])`, "giu"),
    ))
      passages.set(`number ${number}`, label);
  return passages;
};

const blocksOf = (text: string) => text.trim().split(/\n\s*\n/);

const paragraphs = (text: string) =>
  blocksOf(text).filter((block) => !/^\s*[#>]/.test(block)).length;

function passageProblems(
  text: string,
  books: ReadonlyMap<string, number>,
  english: string,
  englishBooks: ReadonlyMap<string, number>,
  rules: LanguageRules,
) {
  const cited = passagesOf(text, books, rules);
  const expected = passagesOf(english, englishBooks, ENGLISH_WORDING);
  return [
    ...[...expected]
      .filter(([key]) => !cited.has(key))
      .map(([, label]) => `does not cite ${label}, which the English cites`),
    ...[...cited]
      .filter(([key]) => !expected.has(key))
      .map(([, label]) => `cites ${label}, which the English does not cite`),
  ];
}

export const verseKeys = ({
  bookId,
  chapter,
  verseStart = 1,
  verseEnd = verseStart,
}: Reference) =>
  Array.from(
    { length: Math.min(verseEnd - verseStart + 1, LONGEST_CHAPTER) },
    (_, index) => `${bookId}:${chapter}:${verseStart + index}`,
  );

const withoutEdges = (phrase: string) =>
  phrase.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

const lowerFirst = (phrase: string) =>
  phrase.charAt(0).toLowerCase() + phrase.slice(1);

const upperFirst = (phrase: string) =>
  phrase.charAt(0).toUpperCase() + phrase.slice(1);

const straight = (text: string) => text.replaceAll("’", "'");

function holds(verse: string, phrase: string) {
  const words = withoutEdges(straight(phrase));
  if (!words) return false;
  return [words, lowerFirst(words), upperFirst(words)].some((form) => {
    return new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegExp(form)}(?![\\p{L}\\p{N}])`,
      "u",
    ).test(straight(verse));
  });
}

export function translatedDevotionalProblems({
  language,
  text,
  english,
  day,
  englishBooks,
  verseCounts,
  quotedVerses,
}: TranslatedDevotionalInput): string[] {
  const rules = DEVOTIONAL_LANGUAGES[language];
  const books = booksIn(language);
  const problems = validateDevotional({ text, day, books, verseCounts, rules });

  if (paragraphs(text) !== paragraphs(english))
    problems.push(
      `has ${paragraphs(text)} paragraphs where the English has ${paragraphs(english)}`,
    );

  const [blocks, englishBlocks] = [blocksOf(text), blocksOf(english)];
  const compared: [string, string][] =
    blocks.length === englishBlocks.length
      ? blocks.map((block, index) => [block, englishBlocks[index]])
      : [[text, english]];
  for (const [block, source] of compared)
    problems.push(
      ...passageProblems(block, books, source, englishBooks, rules),
    );

  for (const loose of withoutReferences(text, books).match(/\d+:\d+/g) ?? [])
    problems.push(`has ${loose} without the name of its book`);

  for (const { phrase, verses } of quotedPhrases(text, books)) {
    if (verses.length === 0) continue;
    const keys = verses.map(verseKeys);
    if (!keys.flat().some((key) => quotedVerses[key]))
      problems.push(
        `quotes "${phrase}" from a verse that is not kept: run plans:keep-verses`,
      );
    else if (
      !keys.some((range) =>
        holds(range.map((key) => quotedVerses[key] ?? "").join(" "), phrase),
      )
    )
      problems.push(
        `quotes "${phrase}", which is not in the verse it cites word for word`,
      );
  }

  const leftover = text.match(BIBLE_FILE_LEFTOVER);
  if (leftover)
    problems.push(
      `has "${leftover[0]}", which is left over in the Bible file and is not Scripture`,
    );

  const refused = withoutQuotes(text).match(rules.refusedWords);
  if (refused) problems.push(`uses "${refused[1]}"`);
  return problems;
}
