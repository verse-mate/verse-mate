import {
  type DevotionalRules,
  type DevotionalSegment,
  ENGLISH_BIBLE_VERSION,
  type Reference,
  quotedPhrases,
  referencesIn,
  validateDevotional,
} from "./devotional-validation";
import { PLAN_LANGUAGES, PSALMS } from "./plan-language";

type LanguageRules = DevotionalRules & { refusedWords: RegExp };

export const DEVOTIONAL_LANGUAGES: Readonly<Record<string, LanguageRules>> = {
  es: {
    maxWords: 300,
    otherQuotationMark: /[‘’‚‹›«»„“”']/,
    questionOpening: "¿",
    bibleVersion: new RegExp(
      `${ENGLISH_BIBLE_VERSION.source}|(Reina[- ]Valera|RVR?(?:19)?(?:09|60|95|A|C)?\\b(?=[^a-z]|$)|NVI|NTV|LBLA|NBLA|DHH|TLA|PDT|Nueva Versión Internacional|Nueva Traducción Viviente|Biblia de las Américas|Dios Habla Hoy|Traducción en Lenguaje Actual|(?:Biblia en )?Español Sencillo)`,
    ),
    refusedWords: /(?<!\p{L})(usted|vosotros|vosotras|vuestr[oa]s?)(?!\p{L})/iu,
  },
};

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

const passagesOf = (text: string, books: ReadonlyMap<string, number>) =>
  new Map(
    referencesIn(text, books).map((reference) => [
      passageKey(reference),
      reference.label,
    ]),
  );

const paragraphs = (text: string) =>
  text
    .trim()
    .split(/\n\s*\n/)
    .filter((block) => !/^\s*[#>]/.test(block)).length;

export const verseKeys = ({
  bookId,
  chapter,
  verseStart = 1,
  verseEnd = verseStart,
}: Reference) =>
  Array.from(
    { length: verseEnd - verseStart + 1 },
    (_, index) => `${bookId}:${chapter}:${verseStart + index}`,
  );

const withoutEdges = (phrase: string) =>
  phrase.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

const lowerFirst = (phrase: string) =>
  phrase.charAt(0).toLowerCase() + phrase.slice(1);

const upperFirst = (phrase: string) =>
  phrase.charAt(0).toUpperCase() + phrase.slice(1);

function holds(verse: string, phrase: string) {
  const words = withoutEdges(phrase);
  return [words, lowerFirst(words), upperFirst(words)].some((form) => {
    const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(
      `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
      "u",
    ).test(verse);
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

  const [cited, expected] = [
    passagesOf(text, books),
    passagesOf(english, englishBooks),
  ];
  for (const [key, label] of expected)
    if (!cited.has(key))
      problems.push(`does not cite ${label}, which the English cites`);
  for (const [key, label] of cited)
    if (!expected.has(key))
      problems.push(`cites ${label}, which the English does not cite`);

  for (const { phrase, verses } of quotedPhrases(text, books))
    if (
      verses.length > 0 &&
      !verses.some((reference) =>
        holds(
          verseKeys(reference)
            .map((key) => quotedVerses[key] ?? "")
            .join(" "),
          phrase,
        ),
      )
    )
      problems.push(
        `quotes "${phrase}", which is not in the verse it cites word for word`,
      );

  const refused = text.match(rules.refusedWords);
  if (refused) problems.push(`uses "${refused[1]}"`);
  return problems;
}
