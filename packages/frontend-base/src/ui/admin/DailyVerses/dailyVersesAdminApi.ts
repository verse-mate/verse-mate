import { api } from "backend-api";

export interface DailyVerseTag {
  id: string;
  slug: string;
  label: string;
}

export interface DailyVerse {
  id: string;
  book_id: number;
  chapter_number: number;
  verse_start: number;
  verse_end: number | null;
  note: string | null;
  is_active: boolean;
  tags: DailyVerseTag[];
}

export interface DailyVerseHistoryRow {
  id: string;
  pick_date: string;
  daily_verse_id: string;
  book_id: number;
  chapter_number: number;
  verse_start: number;
  verse_end: number | null;
}

export interface DailyVerseInput {
  book_id: number;
  chapter_number: number;
  verse_start: number;
  verse_end: number | null;
  note: string | null;
  is_active: boolean;
  tag_ids: string[];
}

export interface DailyVersePool {
  items: DailyVerse[];
  total: number;
}

const versesApi = () => (api.admin as any)["daily-verses"];
const tagsApi = () => (api.admin as any)["daily-verse-tags"];

const read = async <T>(request: Promise<{ data: T; error: unknown }>) => {
  const { data, error } = await request;
  if (error) throw error;
  return data;
};

export const getDailyVerses = () =>
  read<DailyVersePool>(versesApi().get({ query: { limit: "200" } }));

export const createDailyVerse = (input: DailyVerseInput) =>
  versesApi().post(input);

export const updateDailyVerse = (id: string, input: DailyVerseInput) =>
  versesApi()[id].put(input);

export const deleteDailyVerse = (id: string) => versesApi()[id].delete();

export const getDailyVerseHistory = async () =>
  (
    await read<{ history: DailyVerseHistoryRow[] }>(
      versesApi().history.get({ query: { limit: "50" } }),
    )
  ).history;

export const getDailyVerseTags = async () =>
  (await read<{ tags: DailyVerseTag[] }>(tagsApi().get())).tags;

export const createDailyVerseTag = (tag: Omit<DailyVerseTag, "id">) =>
  tagsApi().post(tag);
