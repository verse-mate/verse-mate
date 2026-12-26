import type { Batch, Chosen, Now, Summary } from "./batchesAdminApi";

const PARENTS = [
  "bible",
  "rephrase-bible",
  "translate-bible",
  "topic-explanations-parent",
  "topic-translate-all",
  "auto-highlight-bible",
];

const REMADE_IN_OTHER_LANGUAGES = ["book", "regenerate-book"];

const RUNNING = ["validating", "in_progress", "finalizing"];

export const isParent = ({ batch_type }: Batch) => PARENTS.includes(batch_type);

export const mayHaveTranslations = ({ batch_type }: Batch) =>
  REMADE_IN_OTHER_LANGUAGES.includes(batch_type);

export const isRunning = (status: string) => RUNNING.includes(status);

export const labelOf = (status: string) => {
  const words = status.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const inBrackets = (text: string | null | undefined) =>
  text && text !== "N/A" ? ` (${text})` : "";

const topicsOf = ({ topic_id, topic_category }: Batch) =>
  topic_id ? "one topic" : topic_category === "all" ? null : topic_category;

const TOPIC_NAMES: Record<string, string> = {
  "topic-discovery": "Topic Discovery",
  "topic-references": "Topic References",
  "topic-explanations": "Topic Explanations",
  "topic-explanations-parent": "Topic Explanations",
  "topic-translate-all": "Topic Translation",
  "topic-translate-names": "Topic Names",
  "topic-translate": "Topic Explanations",
};

const WHOLE: Record<string, string> = {
  bible: "Entire Bible",
  "rephrase-bible": "Entire Bible",
  "translate-bible": "Entire Bible",
  "auto-highlight-bible": "Auto-Highlights, all books",
};

const placeOf = (batch: Batch) => {
  const topics = TOPIC_NAMES[batch.batch_type];
  if (topics)
    return batch.topic_name ?? `${topics}${inBrackets(topicsOf(batch))}`;
  return WHOLE[batch.batch_type] ?? batch.book_name ?? "No book";
};

export const nameOf = (batch: Batch) =>
  `${placeOf(batch)}${inBrackets(batch.target_language_code ?? batch.bible_version)}`;

export const costOf = (cost: number | null | undefined) =>
  typeof cost === "number" ? `$${cost.toFixed(4)}` : "Unknown";

export const requestsOf = ({ total, completed, failed }: Now) =>
  total
    ? `${completed} of ${total} done${failed ? `, ${failed} failed` : ""}`
    : null;

export const wordsFor = (found: Now | Summary | null) => {
  if (!found) return "Nothing inside yet. Check again in a few minutes";
  return "status_progress_text" in found
    ? found.status_progress_text
    : [labelOf(found.status), requestsOf(found)].filter(Boolean).join(", ");
};

export const languageOf = (written: string) => {
  try {
    const [code] = Intl.getCanonicalLocales(written.trim());
    const names = new Intl.DisplayNames(["en"], {
      type: "language",
      fallback: "none",
    });
    const name = code && names.of(code);
    return name ? { code, name } : null;
  } catch {
    return null;
  }
};

export const inOrder = (chapters: number[]) =>
  [...chapters].sort((one, other) => one - other);

export const rangesOf = (chapters: number[]) =>
  inOrder(chapters)
    .reduce<[number, number][]>((ranges, chapter) => {
      const last = ranges.at(-1);
      if (last && last[1] === chapter - 1) last[1] = chapter;
      else ranges.push([chapter, chapter]);
      return ranges;
    }, [])
    .map(([first, last]) => (first === last ? first : `${first} to ${last}`))
    .join(", ");

export const bookIn = ({ book }: Chosen) =>
  book ? `all of ${book}` : "the whole Bible";

export const placeIn = (chosen: Chosen) =>
  chosen.chapters.length
    ? `${chosen.book} ${rangesOf(chosen.chapters)}`
    : bookIn(chosen);
