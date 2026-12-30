export const BYLINE_CHUNK_SIZE = 40;
export const BYLINE_CHUNK_THRESHOLD = 50;
export const MIN_SUMMARY_SENTENCES = 3;
export const BYLINE_SUMMARY_REQUIREMENT = `- Every verse's ### Summary must contain at least ${MIN_SUMMARY_SENTENCES} complete sentences, however short the verse is.`;

const SENTENCE_TITLES = /\b(?:e\.g|i\.e|cf|vs|vv|Mr|Mrs|Ms|Dr|St|Jr|Sr)\./gi;
const LATIN_SENTENCE_END =
  /[.!?]+["'”’)\]]*(?=\s+["'“‘(\[]?[\p{Lu}\p{Lo}]|\s*$)/gu;
const OTHER_SENTENCE_END = /[।。！？؟]+/gu;
const ENDS_WITH_TERMINATOR = /[.!?।。！？؟]["'”’)\]]*$/u;

export function countSentences(text: string): number {
  const plain = text
    .replace(/[*_`]/g, "")
    .replace(SENTENCE_TITLES, (title) => title.slice(0, -1))
    .trim();
  if (!plain) return 0;
  const endings =
    (plain.match(LATIN_SENTENCE_END)?.length ?? 0) +
    (plain.match(OTHER_SENTENCE_END)?.length ?? 0);
  return endings + (ENDS_WITH_TERMINATOR.test(plain) ? 0 : 1);
}

function summaryRetryHint(shortVerses: number[]): string {
  const list = shortVerses.map((v) => `verse ${v}`).join(", ");
  return `\n\n- Previous attempt gave a Summary shorter than ${MIN_SUMMARY_SENTENCES} complete sentences for ${list}. Write at least ${MIN_SUMMARY_SENTENCES} complete sentences in every verse's Summary.`;
}

export type BylineVerse = {
  verseNumber: number;
  text: string;
};

type GenerateBylineChunkParams = {
  prompt: string;
  startVerse: number;
  endVerse: number;
  isFirst: boolean;
  attempt: number;
};

type GenerateChunkedBylineParams = {
  verses: BylineVerse[];
  bookName: string;
  chapterNumber: number;
  /** The resolved byline user prompt template (with {bookName}/{chapterNumber}/{language} already replaced) */
  bylineTemplate: string;
  chunkSize?: number;
  maxRetries?: number;
  logPrefix?: string;
  enforceSummaryMinimum?: boolean;
  generateChunk: (params: GenerateBylineChunkParams) => Promise<string>;
};

type ChunkCoverage = {
  valid: boolean;
  reason: string;
  mentionsInRange: number[];
};

const REFUSAL_PATTERN =
  /\b(?:can(?:not|'t)|unable|won't|exceed(?:s|ed|ing)?)\b[\s\S]{0,120}\b(?:limit|single response|single message|token|length|size)\b/i;

export function toBylineVerses(
  verses: Array<{
    verse_number?: number;
    verseNumber?: number;
    verseId?: number;
    text: string;
  }>,
): BylineVerse[] {
  return verses
    .map((v) => ({
      verseNumber: v.verse_number ?? v.verseNumber ?? v.verseId ?? 0,
      text: v.text,
    }))
    .filter((v) => Number.isFinite(v.verseNumber) && v.verseNumber > 0)
    .sort((a, b) => a.verseNumber - b.verseNumber);
}

function buildRangePrompt({
  bookName,
  chapterNumber,
  startVerse,
  endVerse,
  versesText,
  isFirst,
  isRetry,
  bylineTemplate,
}: {
  bookName: string;
  chapterNumber: number;
  startVerse: number;
  endVerse: number;
  versesText: string;
  isFirst: boolean;
  isRetry: boolean;
  bylineTemplate: string;
}) {
  let prompt = bylineTemplate
    .replaceAll("{verseRange}", `verses ${startVerse} through ${endVerse}`)
    .replaceAll(
      "{verseRangeContext}",
      `Biblical Text (${bookName} ${chapterNumber} verses ${startVerse}-${endVerse}):\n${versesText}`,
    );

  if (!isFirst) {
    prompt +=
      "\n\n- Do NOT include the title heading — this is a continuation of a chunked generation.";
  }
  if (isRetry) {
    prompt += `\n\n- Previous attempt did not fully cover the required range. Ensure you include every verse from ${startVerse} to ${endVerse}.`;
  }

  return prompt;
}

function collectVerseMentionsForChapter(
  output: string,
  chapterNumber: number,
): number[] {
  const chapterPattern = new RegExp(
    `\\b${chapterNumber}\\s*[:\\-]\\s*(\\d{1,3})\\b`,
    "g",
  );
  const simpleHeadingPattern = /^##\s*(\d{1,3})\b/gm;

  const chapterMentions = [...output.matchAll(chapterPattern)]
    .map((m) => Number.parseInt(m[1], 10))
    .filter((n) => Number.isFinite(n));

  const simpleMentions = [...output.matchAll(simpleHeadingPattern)]
    .map((m) => Number.parseInt(m[1], 10))
    .filter((n) => Number.isFinite(n));

  return [...chapterMentions, ...simpleMentions];
}

/**
 * Returns the verse numbers in [startVerse, endVerse] that either have no
 * `## …:V` heading or whose heading is not followed by any non-empty summary
 * prose (the `>` blockquote verse text and `###` sub-headers such as
 * `### Summary` / `### Analysis` do not count as prose). An empty array means
 * every requested verse has a non-empty summary.
 *
 * This is the completeness guard that was missing when Mark 10:29 shipped
 * without a summary — the mobile "Verse Insight" tooltip then showed
 * "No specific insight available for this verse". Unlike the reverted VER-120
 * quality gate (which required ≥3 sentences and, worse, wired a remediation
 * loop into backend startup — see PR #253), this only checks *presence* of a
 * non-empty summary, never rejects legitimately short content, and runs purely
 * at generation time.
 */
export function findVersesMissingSummary(
  output: string,
  chapterNumber: number,
  startVerse: number,
  endVerse: number,
): number[] {
  const chapterHeading = new RegExp(
    `\\b${chapterNumber}\\s*[:\\-]\\s*(\\d{1,3})\\b`,
  );
  const simpleHeading = /^##\s*(\d{1,3})\b/;
  const proseLength = new Map<number, number>();
  let current: number | null = null;

  for (const line of output.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("## ")) {
      const cv = line.match(chapterHeading);
      const simple = line.match(simpleHeading);
      current = cv
        ? Number.parseInt(cv[1], 10)
        : simple
          ? Number.parseInt(simple[1], 10)
          : null;
      if (current !== null && !proseLength.has(current)) {
        proseLength.set(current, 0);
      }
      continue;
    }
    if (current === null) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(">") || trimmed.startsWith("#"))
      continue;
    proseLength.set(current, (proseLength.get(current) ?? 0) + trimmed.length);
  }

  const missing: number[] = [];
  for (let v = startVerse; v <= endVerse; v++) {
    if ((proseLength.get(v) ?? 0) === 0) missing.push(v);
  }
  return missing;
}

function summaryTextByVerse(
  output: string,
  chapterNumber: number,
): Map<number, string> {
  const chapterHeading = new RegExp(
    `\\b${chapterNumber}\\s*[:\\-]\\s*(\\d{1,3})\\b`,
  );
  const simpleHeading = /^##\s*(\d{1,3})\b/;
  const boldLabel = /^\*\*([^*]+?)\*\*:?\s*/;
  const summaryProse = new Map<number, string[]>();
  const otherProse = new Map<number, string[]>();
  let current: number | null = null;
  let inSummary = false;

  for (const line of output.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("## ")) {
      const cv = line.match(chapterHeading);
      const simple = line.match(simpleHeading);
      current = cv
        ? Number.parseInt(cv[1], 10)
        : simple
          ? Number.parseInt(simple[1], 10)
          : null;
      inSummary = false;
      continue;
    }
    if (current === null) continue;
    let trimmed = line.trim();
    if (trimmed.startsWith("#")) {
      inSummary = /^#{3,}\s*summary\s*:?\s*$/i.test(trimmed);
      continue;
    }
    const label = trimmed.match(boldLabel);
    if (label) {
      inSummary = /^summary\s*:?$/i.test(label[1].trim());
      trimmed = trimmed.slice(label[0].length).trim();
    }
    if (!trimmed || trimmed.startsWith(">")) continue;
    if (!inSummary && /^["“]/.test(trimmed)) continue;
    const bucket = inSummary ? summaryProse : otherProse;
    bucket.set(current, [...(bucket.get(current) ?? []), trimmed]);
  }

  const text = new Map<number, string>();
  for (const verse of new Set([...summaryProse.keys(), ...otherProse.keys()])) {
    text.set(
      verse,
      (summaryProse.get(verse) ?? otherProse.get(verse) ?? []).join(" "),
    );
  }
  return text;
}

export function findVersesWithShortSummary(
  output: string,
  chapterNumber: number,
  startVerse: number,
  endVerse: number,
): number[] {
  const summaries = summaryTextByVerse(output, chapterNumber);
  const short: number[] = [];
  for (let v = startVerse; v <= endVerse; v++) {
    if (countSentences(summaries.get(v) ?? "") < MIN_SUMMARY_SENTENCES) {
      short.push(v);
    }
  }
  return short;
}

export async function generateBylineWithSummaryMinimum({
  prompt,
  chapterNumber,
  startVerse,
  endVerse,
  maxRetries = 1,
  logPrefix = "[BYLINE]",
  generate,
}: {
  prompt: string;
  chapterNumber: number;
  startVerse: number;
  endVerse: number;
  maxRetries?: number;
  logPrefix?: string;
  generate: (prompt: string) => Promise<string>;
}): Promise<string> {
  let best: { text: string; missing: number; short: number[] } | null = null;
  let nextPrompt = prompt;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const text = await generate(nextPrompt);
    const missing = findVersesMissingSummary(
      text,
      chapterNumber,
      startVerse,
      endVerse,
    ).length;
    const short = findVersesWithShortSummary(
      text,
      chapterNumber,
      startVerse,
      endVerse,
    );
    if (
      !best ||
      missing < best.missing ||
      (missing === best.missing && short.length < best.short.length)
    ) {
      best = { text, missing, short };
    }
    if (short.length === 0) break;
    console.warn(
      `${logPrefix} attempt ${attempt + 1}/${maxRetries + 1}: summaries under ${MIN_SUMMARY_SENTENCES} sentences for verses [${short.join(", ")}]`,
    );
    nextPrompt = `${prompt}${summaryRetryHint(short)}`;
  }

  if (best && best.short.length > 0) {
    console.warn(
      `${logPrefix} keeping the attempt with the fewest short summaries: [${best.short.join(", ")}]`,
    );
  }
  return best?.text ?? "";
}

/** Widget summaries are clamped to this many characters (GH-265 design). */
/**
 * Upper bound on the widget summary, in characters.
 *
 * Raised 220 → 800 (GH-265 UX follow-up). 220 was discarding roughly half the
 * available copy: measured across 336 verses the summaries run 73–606 chars
 * (median 234, p90 425), so the clamp was firing for about half of them and
 * appending an ellipsis the client then had no way to undo.
 *
 * Truncation is a presentation concern, and one server constant cannot serve
 * two platforms, three iOS widget families, and an unbounded range of Android
 * cell sizes — real cells measured 483dp against a 336dp design. Clients now
 * decide what fits from their own measured height. 800 sits above the measured
 * maximum, so it is "no cap" for every real verse while still bounding a
 * pathological byline.
 *
 * Consumed only by the widget path (`resolveVerseSummary` → the `explanation`
 * field on /bible/verse-of-the-day). The reader does not use it, and the daily
 * push builds its body from verse text.
 *
 * Raised again 800 → 2000. 800 was set against a sample of 336 *single verses*,
 * whose longest summary was 606 — but the endpoint serves the curated
 * `daily_verses` pool, and 23 of its 93 entries are multi-verse **ranges**,
 * whose summaries concatenate. Measured across that pool in every language, 73
 * of 561 verse×language combinations (13%) still exceeded 800, up to 1843:
 * Psalm 23, Psalm 121 and 1 Corinthians 13 among them — the best-known verses,
 * because the popular ones carry the richest bylines. 2000 clears the measured
 * maximum with room, and the client decides what fits from its own height.
 */
export const VERSE_SUMMARY_MAX_CHARS = 2000;

/**
 * Pull the short, prose-only summary for [startVerse, endVerse] out of a byline
 * explanation — the same per-verse insight the reader shows when a verse is
 * tapped, condensed for surfaces with no room for markdown (the home-screen
 * widget's "Why it matters" panel, GH-265).
 *
 * Walks `## …:V` headings exactly like `findVersesMissingSummary`, but keeps the
 * prose instead of measuring it. Only the `### Summary` sub-section is taken
 * when present; the generation prompt also emits `### Analysis` bullets, which
 * are far too long for a widget. When a section has no `### Summary` sub-header
 * every prose line is used instead — the same hardening the mobile parser needed
 * after Mark 10:29 shipped with a renamed sub-header.
 *
 * Markdown emphasis and list bullets are stripped, and the result is clamped at
 * a word boundary. Returns null when the requested verses have no prose at all
 * (an ungenerated or incomplete chapter), which callers render as "no summary".
 */
export function extractVerseSummary(
  output: string,
  chapterNumber: number,
  startVerse: number,
  endVerse: number,
  maxChars: number = VERSE_SUMMARY_MAX_CHARS,
): string | null {
  if (!output) return null;

  const chapterHeading = new RegExp(
    `\\b${chapterNumber}\\s*[:\\-]\\s*(\\d{1,3})\\b`,
  );
  const simpleHeading = /^##\s*(\d{1,3})\b/;

  // Per verse: prose under `### Summary`, and prose under any other sub-header.
  const summaryProse = new Map<number, string[]>();
  const otherProse = new Map<number, string[]>();
  let current: number | null = null;
  let inSummarySection = false;

  for (const line of output.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("## ") && !line.startsWith("### ")) {
      const cv = line.match(chapterHeading);
      const simple = line.match(simpleHeading);
      current = cv
        ? Number.parseInt(cv[1], 10)
        : simple
          ? Number.parseInt(simple[1], 10)
          : null;
      inSummarySection = false;
      continue;
    }
    if (current === null) continue;

    const trimmed = line.trim();
    // A `###`+ sub-header switches which bucket the following prose lands in.
    if (trimmed.startsWith("#")) {
      inSummarySection = /^#{3,}\s*summary\b/i.test(trimmed);
      continue;
    }
    // The `>` blockquote is the verse text itself, not commentary.
    if (!trimmed || trimmed.startsWith(">")) continue;

    const bucket = inSummarySection ? summaryProse : otherProse;
    const lines = bucket.get(current) ?? [];
    // Drop the list marker here, while the line is still a line — once the
    // lines are joined into one string a `^`-anchored strip can't see them.
    lines.push(trimmed.replace(/^[-*+]\s+/, ""));
    bucket.set(current, lines);
  }

  const parts: string[] = [];
  for (let v = startVerse; v <= endVerse; v++) {
    const prose = summaryProse.get(v) ?? otherProse.get(v);
    if (prose?.length) parts.push(prose.join(" "));
  }
  if (parts.length === 0) return null;

  return clampToWord(stripMarkdown(parts.join(" ")), maxChars);
}

/** Flatten markdown to plain prose: emphasis and links removed. */
function stripMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Truncate at the last word boundary within `maxChars`, adding an ellipsis. */
function clampToWord(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  // Reserve one char for the ellipsis.
  const cut = text.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:]$/, "")}…`;
}

function validateChunkCoverage({
  output,
  chapterNumber,
  startVerse,
  endVerse,
}: {
  output: string;
  chapterNumber: number;
  startVerse: number;
  endVerse: number;
}): ChunkCoverage {
  if (!output.trim()) {
    return { valid: false, reason: "empty-output", mentionsInRange: [] };
  }

  if (REFUSAL_PATTERN.test(output)) {
    return { valid: false, reason: "model-refusal", mentionsInRange: [] };
  }

  const mentions = collectVerseMentionsForChapter(output, chapterNumber);
  const mentionsInRange = mentions
    .filter((n) => n >= startVerse && n <= endVerse)
    .sort((a, b) => a - b);

  const hasStart = mentionsInRange.includes(startVerse);
  const hasEnd = mentionsInRange.includes(endVerse);

  if (!hasStart || !hasEnd) {
    return {
      valid: false,
      reason:
        !hasStart && !hasEnd
          ? "missing-range-boundaries"
          : !hasStart
            ? "missing-start-verse"
            : "missing-end-verse",
      mentionsInRange,
    };
  }

  const missingSummaries = findVersesMissingSummary(
    output,
    chapterNumber,
    startVerse,
    endVerse,
  );
  if (missingSummaries.length > 0) {
    return {
      valid: false,
      reason: `missing-verse-summaries:${missingSummaries.slice(0, 12).join(",")}`,
      mentionsInRange,
    };
  }

  return { valid: true, reason: "ok", mentionsInRange };
}

export async function generateChunkedByline({
  verses,
  bookName,
  chapterNumber,
  bylineTemplate,
  chunkSize = BYLINE_CHUNK_SIZE,
  maxRetries = 1,
  logPrefix = "[BYLINE_CHUNK]",
  enforceSummaryMinimum = true,
  generateChunk,
}: GenerateChunkedBylineParams): Promise<string> {
  const sortedVerses = [...verses].sort(
    (a, b) => a.verseNumber - b.verseNumber,
  );

  if (sortedVerses.length === 0) {
    throw new Error("Cannot chunk byline generation without verses");
  }

  const maxVerseNumber = sortedVerses[sortedVerses.length - 1].verseNumber;
  const chunks: string[] = [];

  for (
    let startVerse = sortedVerses[0].verseNumber;
    startVerse <= maxVerseNumber;
    startVerse += chunkSize
  ) {
    const endVerse = Math.min(startVerse + chunkSize - 1, maxVerseNumber);
    const isFirst = startVerse === sortedVerses[0].verseNumber;

    const versesText = sortedVerses
      .filter((v) => v.verseNumber >= startVerse && v.verseNumber <= endVerse)
      .map((v) => `${v.verseNumber}. ${v.text}`)
      .join("\n");

    if (!versesText.trim()) {
      throw new Error(
        `No verse text found for range ${startVerse}-${endVerse}`,
      );
    }

    let best: { text: string; short: number[] } | null = null;
    let lastReason = "unknown";
    let retryHint = "";
    let coverageFailed = false;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const prompt = `${buildRangePrompt({
        bookName,
        chapterNumber,
        startVerse,
        endVerse,
        versesText,
        isFirst,
        isRetry: coverageFailed,
        bylineTemplate,
      })}${retryHint}`;

      const attemptLabel = `${logPrefix} verses ${startVerse}-${endVerse} attempt ${attempt + 1}/${maxRetries + 1}`;
      console.log(`${attemptLabel} generating`);

      const chunkText = await generateChunk({
        prompt,
        startVerse,
        endVerse,
        isFirst,
        attempt,
      });

      const coverage = validateChunkCoverage({
        output: chunkText,
        chapterNumber,
        startVerse,
        endVerse,
      });

      if (!coverage.valid) {
        lastReason = coverage.reason;
        coverageFailed = true;
        retryHint = "";
        console.warn(
          `${attemptLabel} invalid (${coverage.reason}), mentions in range: [${coverage.mentionsInRange.join(", ")}]`,
        );
        continue;
      }

      const short = enforceSummaryMinimum
        ? findVersesWithShortSummary(
            chunkText,
            chapterNumber,
            startVerse,
            endVerse,
          )
        : [];
      if (!best || short.length < best.short.length) {
        best = { text: chunkText, short };
      }
      if (short.length === 0) {
        console.log(`${attemptLabel} valid`);
        break;
      }
      coverageFailed = false;
      retryHint = summaryRetryHint(short);
      console.warn(
        `${attemptLabel} summaries under ${MIN_SUMMARY_SENTENCES} sentences for verses [${short.join(", ")}]`,
      );
    }

    if (!best) {
      throw new Error(
        `Failed to generate valid chunk for verses ${startVerse}-${endVerse}: ${lastReason}`,
      );
    }
    if (best.short.length > 0) {
      console.warn(
        `${logPrefix} verses ${startVerse}-${endVerse}: keeping the attempt with the fewest short summaries [${best.short.join(", ")}]`,
      );
    }

    chunks.push(best.text);
  }

  return chunks.join("\n\n");
}

/**
 * Like generateChunkedByline but fires all chunks in parallel.
 * Use for playground/sync calls where latency matters.
 */
export async function generateChunkedBylineParallel({
  verses,
  bookName,
  chapterNumber,
  bylineTemplate,
  chunkSize = BYLINE_CHUNK_SIZE,
  maxRetries = 1,
  logPrefix = "[BYLINE_CHUNK_PARALLEL]",
  enforceSummaryMinimum = true,
  generateChunk,
}: GenerateChunkedBylineParams): Promise<string> {
  const chunkPrompts = buildBylineChunkPrompts({
    verses,
    bookName,
    chapterNumber,
    bylineTemplate,
    chunkSize,
  });

  if (chunkPrompts.length === 0) {
    throw new Error("Cannot chunk byline generation without verses");
  }

  const results = await Promise.all(
    chunkPrompts.map(async (chunk) => {
      let best: { text: string; short: number[] } | null = null;
      let lastReason = "unknown";
      let retryHint = "";

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const attemptLabel = `${logPrefix} verses ${chunk.startVerse}-${chunk.endVerse} attempt ${attempt + 1}/${maxRetries + 1}`;
        console.log(`${attemptLabel} generating`);

        const text = await generateChunk({
          prompt: `${chunk.prompt}${retryHint}`,
          startVerse: chunk.startVerse,
          endVerse: chunk.endVerse,
          isFirst: chunk.chunkIndex === 0,
          attempt,
        });

        const coverage = validateChunkCoverage({
          output: text,
          chapterNumber,
          startVerse: chunk.startVerse,
          endVerse: chunk.endVerse,
        });

        if (!coverage.valid) {
          lastReason = coverage.reason;
          retryHint = "";
          console.warn(
            `${attemptLabel} invalid (${coverage.reason}), mentions: [${coverage.mentionsInRange.join(", ")}]`,
          );
          continue;
        }

        const short = enforceSummaryMinimum
          ? findVersesWithShortSummary(
              text,
              chapterNumber,
              chunk.startVerse,
              chunk.endVerse,
            )
          : [];
        if (!best || short.length < best.short.length) {
          best = { text, short };
        }
        if (short.length === 0) {
          console.log(`${attemptLabel} valid`);
          break;
        }
        retryHint = summaryRetryHint(short);
        console.warn(
          `${attemptLabel} summaries under ${MIN_SUMMARY_SENTENCES} sentences for verses [${short.join(", ")}]`,
        );
      }

      if (!best) {
        throw new Error(
          `Failed to generate valid chunk for verses ${chunk.startVerse}-${chunk.endVerse}: ${lastReason}`,
        );
      }
      if (best.short.length > 0) {
        console.warn(
          `${logPrefix} verses ${chunk.startVerse}-${chunk.endVerse}: keeping the attempt with the fewest short summaries [${best.short.join(", ")}]`,
        );
      }

      return { chunkIndex: chunk.chunkIndex, text: best.text };
    }),
  );

  return stitchBylineChunks(results);
}

export function shouldUseBylineChunking(
  explanationType: string,
  verseCount: number,
) {
  return explanationType === "byline" && verseCount > BYLINE_CHUNK_THRESHOLD;
}

export type BylineChunkPrompt = {
  prompt: string;
  startVerse: number;
  endVerse: number;
  chunkIndex: number;
  totalChunks: number;
};

/**
 * Build chunked prompts for batch/sync use without calling the API.
 * Returns an array of prompt objects, one per chunk.
 */
export function buildBylineChunkPrompts({
  verses,
  bookName,
  chapterNumber,
  bylineTemplate,
  chunkSize = BYLINE_CHUNK_SIZE,
}: {
  verses: BylineVerse[];
  bookName: string;
  chapterNumber: number;
  bylineTemplate: string;
  chunkSize?: number;
}): BylineChunkPrompt[] {
  const sortedVerses = [...verses].sort(
    (a, b) => a.verseNumber - b.verseNumber,
  );

  if (sortedVerses.length === 0) return [];

  const maxVerseNumber = sortedVerses[sortedVerses.length - 1].verseNumber;
  const firstVerse = sortedVerses[0].verseNumber;

  // Pre-calculate total chunks
  let totalChunks = 0;
  for (let s = firstVerse; s <= maxVerseNumber; s += chunkSize) totalChunks++;

  const prompts: BylineChunkPrompt[] = [];
  let chunkIndex = 0;

  for (
    let startVerse = firstVerse;
    startVerse <= maxVerseNumber;
    startVerse += chunkSize
  ) {
    const endVerse = Math.min(startVerse + chunkSize - 1, maxVerseNumber);
    const isFirst = startVerse === firstVerse;

    const versesText = sortedVerses
      .filter((v) => v.verseNumber >= startVerse && v.verseNumber <= endVerse)
      .map((v) => `${v.verseNumber}. ${v.text}`)
      .join("\n");

    prompts.push({
      prompt: buildRangePrompt({
        bookName,
        chapterNumber,
        startVerse,
        endVerse,
        versesText,
        isFirst,
        isRetry: false,
        bylineTemplate,
      }),
      startVerse,
      endVerse,
      chunkIndex,
      totalChunks,
    });

    chunkIndex++;
  }

  return prompts;
}

/**
 * Stitch ordered chunk texts back into a single explanation.
 */
export function stitchBylineChunks(
  chunks: Array<{ chunkIndex: number; text: string }>,
): string {
  return chunks
    .sort((a, b) => a.chunkIndex - b.chunkIndex)
    .map((c) => c.text)
    .join("\n\n");
}

export type BylineTranslationChunk = {
  text: string;
  chunkIndex: number;
  totalChunks: number;
  verseCount: number;
};

/**
 * Split a stitched byline (source language) into translation-friendly chunks.
 * Each chunk contains up to `chunkSize` `## Book Ch:V` sections. Chunk 0 keeps
 * any preamble (e.g. the `# Line-by-Line Analysis...` title). Returns a single
 * chunk if the explanation has <= threshold verse headings.
 */
export function splitBylineForTranslation(
  explanation: string,
  chunkSize = BYLINE_CHUNK_SIZE,
  threshold = BYLINE_CHUNK_THRESHOLD,
): BylineTranslationChunk[] {
  const headingRegex = /^##\s/gm;
  const headingIndices: number[] = [];
  for (const match of explanation.matchAll(headingRegex)) {
    if (match.index !== undefined) headingIndices.push(match.index);
  }

  // Not long enough to chunk — return as single chunk
  if (headingIndices.length <= threshold) {
    return [
      {
        text: explanation,
        chunkIndex: 0,
        totalChunks: 1,
        verseCount: headingIndices.length,
      },
    ];
  }

  const totalChunks = Math.ceil(headingIndices.length / chunkSize);
  const chunks: BylineTranslationChunk[] = [];

  for (let i = 0; i < totalChunks; i++) {
    const startHeadingIdx = i * chunkSize;
    const endHeadingIdx = Math.min(
      startHeadingIdx + chunkSize,
      headingIndices.length,
    );

    // Chunk 0 starts at the beginning of the explanation (keeps the title/preamble).
    // Subsequent chunks start at their first heading.
    const textStart = i === 0 ? 0 : headingIndices[startHeadingIdx];
    // Text ends right before the next chunk's first heading, or at EOF for the last chunk.
    const textEnd =
      endHeadingIdx < headingIndices.length
        ? headingIndices[endHeadingIdx]
        : explanation.length;

    chunks.push({
      text: explanation.slice(textStart, textEnd).trim(),
      chunkIndex: i,
      totalChunks,
      verseCount: endHeadingIdx - startHeadingIdx,
    });
  }

  return chunks;
}
