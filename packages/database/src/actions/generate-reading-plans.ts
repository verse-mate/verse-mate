import { writeFileSync } from "node:fs";
import path from "node:path";
import { sql } from "kysely";

import { db } from "../database";

type Chapter = {
  book_id: number;
  book_name: string;
  chapter_number: number;
  verses: number;
};

type Segment = { book_id: number; chapter_start: number; chapter_end: number };

type Day = { day_number: number; title: string; segments: Segment[] };

type ScheduleSpec = {
  slug: string;
  title: string;
  description: string;
  cover_style: string;
  duration_days: number;
  books: (bookId: number) => boolean;
};

const PUBLISHER = "VerseMate";
const OUTPUT_DIR = path.join(import.meta.dir, "../../data/reading-plans");

const SCHEDULES: ScheduleSpec[] = [
  {
    slug: "bible-in-a-year",
    title: "Bible in a Year",
    description:
      "Read the whole Bible in canonical order, from Genesis to Revelation, in 365 days of about the same length.",
    cover_style: "muted",
    duration_days: 365,
    books: () => true,
  },
  {
    slug: "bible-in-90-days",
    title: "Bible in 90 Days",
    description:
      "Read the whole Bible in canonical order, from Genesis to Revelation, in 90 days of about the same length, around 13 chapters a day.",
    cover_style: "ink",
    duration_days: 90,
    books: () => true,
  },
  {
    slug: "new-testament-in-90-days",
    title: "The New Testament in 90 Days",
    description:
      "Read the New Testament from Matthew to Revelation in three months, a few chapters a day.",
    cover_style: "graphite",
    duration_days: 90,
    books: (bookId) => bookId >= 40,
  },
  {
    slug: "gospels-in-30-days",
    title: "The Gospels in 30 Days",
    description:
      "Walk with Jesus through Matthew, Mark, Luke and John in one month.",
    cover_style: "ink",
    duration_days: 30,
    books: (bookId) => bookId >= 40 && bookId <= 43,
  },
  {
    slug: "psalms-in-30-days",
    title: "Psalms in 30 Days",
    description:
      "Pray through all 150 psalms in a month, with days of about the same length.",
    cover_style: "soft",
    duration_days: 30,
    books: (bookId) => bookId === 19,
  },
  {
    slug: "proverbs-in-31-days",
    title: "Proverbs in 31 Days",
    description: "One chapter of Proverbs a day, for a month of wisdom.",
    cover_style: "soft",
    duration_days: 31,
    books: (bookId) => bookId === 20,
  },
  {
    slug: "john-in-21-days",
    title: "John in 21 Days",
    description:
      "Read the Gospel of John one chapter a day and see who Jesus says he is.",
    cover_style: "ink",
    duration_days: 21,
    books: (bookId) => bookId === 43,
  },
  {
    slug: "acts-in-28-days",
    title: "Acts in 28 Days",
    description:
      "Follow the early church from Jerusalem to Rome, one chapter of Acts a day.",
    cover_style: "graphite",
    duration_days: 28,
    books: (bookId) => bookId === 44,
  },
  {
    slug: "romans-in-16-days",
    title: "Romans in 16 Days",
    description:
      "Read Paul's letter to the Romans one chapter a day, from sin and grace to life in the Spirit.",
    cover_style: "graphite",
    duration_days: 16,
    books: (bookId) => bookId === 45,
  },
];

export function splitByWeight<T>(
  items: T[],
  weight: (item: T) => number,
  parts: number,
): T[][] {
  if (items.length < parts) {
    throw new Error(`${items.length} items cannot fill ${parts} days`);
  }
  const prefix = [0];
  for (const item of items)
    prefix.push(prefix[prefix.length - 1] + weight(item));
  const count = items.length;
  const mean = prefix[count] / parts;
  const longest = Math.ceil(count / parts) * 4 + 5;
  const cost: number[][] = Array.from({ length: parts + 1 }, () =>
    new Array(count + 1).fill(Number.POSITIVE_INFINITY),
  );
  const cut: number[][] = Array.from({ length: parts + 1 }, () =>
    new Array(count + 1).fill(-1),
  );
  cost[0][0] = 0;
  for (let part = 1; part <= parts; part++) {
    const lowest = part;
    const highest = count - (parts - part);
    for (let end = lowest; end <= highest; end++) {
      const earliest = Math.max(part - 1, end - longest);
      for (let start = end - 1; start >= earliest; start--) {
        const before = cost[part - 1][start];
        if (before === Number.POSITIVE_INFINITY) continue;
        const deviation = prefix[end] - prefix[start] - mean;
        const total = before + deviation * deviation;
        if (total < cost[part][end]) {
          cost[part][end] = total;
          cut[part][end] = start;
        }
      }
    }
  }
  if (cut[parts][count] === -1) {
    throw new Error(`no split of ${count} items into ${parts} days`);
  }
  const groups: T[][] = [];
  let end = count;
  for (let part = parts; part > 0; part--) {
    const start = cut[part][end];
    groups.unshift(items.slice(start, end));
    end = start;
  }
  return groups;
}

export function chapterTitle(chapters: Chapter[]): string {
  const runs: { name: string; first: number; last: number }[] = [];
  for (const chapter of chapters) {
    const current = runs.at(-1);
    if (
      current &&
      current.name === chapter.book_name &&
      current.last + 1 === chapter.chapter_number
    ) {
      current.last = chapter.chapter_number;
    } else {
      runs.push({
        name: chapter.book_name,
        first: chapter.chapter_number,
        last: chapter.chapter_number,
      });
    }
  }
  return runs
    .map(({ name, first, last }) =>
      first === last
        ? `${name === "Psalms" ? "Psalm" : name} ${first}`
        : `${name} ${first}-${last}`,
    )
    .join(", ");
}

export function buildSchedule(spec: ScheduleSpec, bible: Chapter[]) {
  const chapters = bible.filter((chapter) => spec.books(chapter.book_id));
  const days: Day[] = splitByWeight(
    chapters,
    (chapter) => chapter.verses,
    spec.duration_days,
  ).map((group, index) => ({
    day_number: index + 1,
    title: chapterTitle(group),
    segments: group.map((chapter) => ({
      book_id: chapter.book_id,
      chapter_start: chapter.chapter_number,
      chapter_end: chapter.chapter_number,
    })),
  }));
  return {
    slug: spec.slug,
    title: spec.title,
    description: spec.description,
    language_code: "en",
    duration_days: spec.duration_days,
    cover_style: spec.cover_style,
    publisher_name: PUBLISHER,
    publisher_url: null,
    days,
  };
}

async function loadBible(): Promise<Chapter[]> {
  return db
    .getOrCreateConnection()
    .selectFrom("chapters")
    .innerJoin("books", "books.book_id", "chapters.book_id")
    .innerJoin("verses", "verses.chapter_id", "chapters.chapter_id")
    .select([
      "chapters.book_id",
      "books.name as book_name",
      "chapters.chapter_number",
      sql<number>`count(distinct verses.verse_number)::int`.as("verses"),
    ])
    .groupBy(["chapters.book_id", "books.name", "chapters.chapter_number"])
    .orderBy("chapters.book_id")
    .orderBy("chapters.chapter_number")
    .execute();
}

if (import.meta.main) {
  const bible = await loadBible();
  if (bible.length !== 1189) {
    throw new Error(
      `expected 1189 chapters with verses, found ${bible.length}`,
    );
  }
  for (const spec of SCHEDULES) {
    const plan = buildSchedule(spec, bible);
    const file = path.join(OUTPUT_DIR, `${spec.slug}.json`);
    writeFileSync(file, `${JSON.stringify(plan, null, 2)}\n`);
    console.log(`wrote ${file}`);
  }
  db.closeConnection();
}
