import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export type SeedSegment = {
  book_id: number;
  chapter_start: number;
  chapter_end: number;
  verse_start?: number;
  verse_end?: number;
};

export type SeedDay = {
  day_number: number;
  title: string;
  devotional_text?: string;
  devotional_credit?: string;
  segments: SeedSegment[];
};

export type SeedPlan = {
  slug: string;
  title: string;
  description: string;
  language_code: string;
  duration_days: number;
  cover_style: string;
  publisher_name: string;
  publisher_url: string | null;
  days: SeedDay[];
};

export type SeedShelf = {
  slug: string;
  title: string;
  plans: string[];
};

const SHELVES_FILE = "shelves.json";

export function loadReadingPlanSeed(directory = import.meta.dir) {
  const read = (file: string) =>
    JSON.parse(readFileSync(path.join(directory, file), "utf8"));
  const plans: SeedPlan[] = readdirSync(directory)
    .filter((file) => file.endsWith(".json") && file !== SHELVES_FILE)
    .sort()
    .map(read);
  const shelves: SeedShelf[] = read(SHELVES_FILE);
  return { plans, shelves };
}
