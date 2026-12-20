import { existsSync, readFileSync, readdirSync } from "node:fs";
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

export type SeedDevotionalDay = {
  text: string;
  writer?: string;
  reviewer?: string;
  review?: string;
};

export type SeedDevotionals = {
  slug: string;
  credit: string;
  days: Record<string, SeedDevotionalDay>;
};

const SHELVES_FILE = "shelves.json";
const DEVOTIONALS_DIRECTORY = "devotionals";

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

export function loadDevotionals(
  directory = path.join(import.meta.dir, DEVOTIONALS_DIRECTORY),
): SeedDevotionals[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => ({
      ...JSON.parse(readFileSync(path.join(directory, file), "utf8")),
      slug: path.basename(file, ".json"),
    }));
}
