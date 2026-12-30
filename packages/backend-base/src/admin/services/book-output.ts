import type ExplanationTypeEnum from "database/src/models/public/ExplanationTypeEnum";
import {
  findVersesMissingSummary,
  stitchBylineChunks,
} from "../../shared/byline-chunking";
import { NOTHING_WRITTEN, readAnswers } from "./batch-answers";

interface Place {
  chapterId: number;
  chapterNumber: number;
  type: ExplanationTypeEnum;
}

export type BookText = Place & { text: string };

interface Byline {
  place: Place;
  expected: number;
  firstVerse: number;
  lastVerse: number;
  chunks: { chunkIndex: number; text: string }[];
}

const WHOLE = /-(\d+)-(summary|byline|detailed)-(\d+)$/;
const CHUNK = /-(\d+)-byline-(\d+)-chunk-(\d+)-of-(\d+)-v(\d+)-(\d+)$/;

export const placeWords = ({ chapterNumber, type }: Place) =>
  `Chapter ${chapterNumber}, ${type}`;

const wholeIn = (id: string): Place | null => {
  const [, chapter, type, chapterId] = id.match(WHOLE) ?? [];
  return type
    ? {
        chapterId: Number(chapterId),
        chapterNumber: Number(chapter),
        type: type as ExplanationTypeEnum,
      }
    : null;
};

const chunkIn = (id: string) => {
  const found = id.match(CHUNK);
  if (!found) return null;
  const [chapterNumber, chapterId, chunkIndex, expected, first, last] = found
    .slice(1)
    .map(Number);
  return { chapterNumber, chapterId, chunkIndex, expected, first, last };
};

const stitched = ({
  place,
  expected,
  firstVerse,
  lastVerse,
  chunks,
}: Byline) => {
  const written = new Set(chunks.map(({ chunkIndex }) => chunkIndex)).size;
  if (written < expected)
    return {
      failure: `${placeWords(place)}: only ${written} of ${expected} parts were written.`,
    };
  const text = stitchBylineChunks(chunks);
  const missing = findVersesMissingSummary(
    text,
    place.chapterNumber,
    firstVerse,
    lastVerse,
  );
  return missing.length > 0
    ? {
        failure: `${placeWords(place)}: no summary for verses ${missing.join(", ")}.`,
      }
    : { text };
};

export function readBookOutput(jsonl: string) {
  const { answers, failures, ...tokens } = readAnswers(jsonl);
  const texts: BookText[] = [];
  const bylines = new Map<number, Byline>();

  for (const { id, text, problem } of answers) {
    const chunk = chunkIn(id);
    if (chunk) {
      const { chapterId, chapterNumber, first, last } = chunk;
      const byline = bylines.get(chapterId) ?? {
        place: {
          chapterId,
          chapterNumber,
          type: "byline" as ExplanationTypeEnum,
        },
        expected: chunk.expected,
        firstVerse: first,
        lastVerse: last,
        chunks: [],
      };
      byline.firstVerse = Math.min(byline.firstVerse, first);
      byline.lastVerse = Math.max(byline.lastVerse, last);
      if (text) byline.chunks.push({ chunkIndex: chunk.chunkIndex, text });
      bylines.set(chapterId, byline);
      continue;
    }

    const place = wholeIn(id);
    if (!place) failures.push(`${id}: it does not say which text it is.`);
    else if (!text)
      failures.push(`${placeWords(place)}: ${problem ?? NOTHING_WRITTEN}`);
    else texts.push({ ...place, text });
  }

  for (const byline of bylines.values()) {
    const { text, failure } = stitched(byline);
    if (failure) failures.push(failure);
    else if (text) texts.push({ ...byline.place, text });
  }

  return { texts, failures, ...tokens };
}
