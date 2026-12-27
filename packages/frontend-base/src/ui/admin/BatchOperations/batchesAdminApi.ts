import { api } from "backend-api";
import { isParent } from "./batches";

export interface Batch {
  id: number;
  batch_type: string;
  openai_batch_id: string | null;
  status: string;
  created_at: string;
  actual_cost: number | null;
  book_name: string | null;
  bible_version: string;
  target_language_code: string | null;
  topic_category: string | null;
  topic_id: string | null;
  topic_name?: string | null;
  error_file_content: string | null;
}

export interface Summary {
  aggregate_status: string;
  status_progress_text: string;
  total_cost: number;
}

export interface Now {
  id: string;
  status: string;
  progress: number;
  total: number;
  completed: number;
  failed: number;
}

export interface Language {
  language_code: string;
  name: string;
  native_name: string;
}

export interface Affected {
  language_code: string;
  language_name: string;
  count: number;
}

export interface Chosen {
  book: string;
  chapters: number[];
  version: string;
  model: string;
  effort: string;
  maxTokens: string;
  types: string[];
  skipExisting: boolean;
}

export interface TopicBatch {
  kind: string;
  category: string;
  topic: string;
  types: string[];
  language: string;
  withReferences: string[];
  translates: string;
  source: string;
  target: string;
  skipExisting: boolean;
}

export interface Missed {
  name: string;
  reason: string;
  unconfirmed?: boolean;
}

export interface Started {
  asked: number;
  missed: Missed[];
  kept: number;
  cancelled: boolean;
}

export interface Stopped {
  stopped?: number;
  refused?: number;
}

export class NoneStarted extends Error {
  status = 409;

  constructor(readonly missed: Missed[]) {
    super("None of them started");
  }
}

export const BATCHES_KEY = ["admin-batches"];
export const PAGE = 50;

export const NOTHING_TO_WRITE = { status: 404 };
const NOT_DONE = { status: 409 };

const admin = () => api.admin as any;

const dataOf = async (request: Promise<{ data: any; error: unknown }>) => {
  const { data, error } = await request;
  if (error) throw error;
  return data;
};

const startedFrom = (answer: any): Started => {
  if (!answer || answer.skipped) throw NOTHING_TO_WRITE;
  const { results, cancelled = false } = answer;
  if (!results) return { asked: 1, missed: [], kept: 0, cancelled };
  const kept = results.filter(({ skipped }: any) => skipped).length;
  const missed = results
    .filter(({ success, skipped }: any) => !success && !skipped)
    .map(({ name, error, unconfirmed }: any) => ({
      name,
      reason: error,
      unconfirmed,
    }));
  const asked = results.length - kept;
  if (!cancelled && asked === 0) throw NOTHING_TO_WRITE;
  if (!cancelled && asked === missed.length) throw new NoneStarted(missed);
  return { asked, missed, kept, cancelled };
};

export const getBatches = (limit: number): Promise<Batch[]> =>
  dataOf(admin()["batch-history"].get({ query: { limit: String(limit) } }));

export const getInside = ({ id }: Batch): Promise<Batch[]> =>
  dataOf(admin()["batch-children"][id].get());

export const getSummary = ({ id }: Batch): Promise<Summary> =>
  dataOf(admin()["batch-summary"][id].get());

export const getNow = ({ openai_batch_id }: Batch): Promise<Now> =>
  dataOf(admin().batch[openai_batch_id as string].get());

export const getLanguages = (): Promise<Language[]> =>
  dataOf(api.bible.languages.get() as any);

const scopeOf = ({ book, chapters }: Chosen) => ({
  type: book ? "book" : "bible",
  bookName: book || undefined,
  chapters: chapters.length ? chapters : undefined,
});

const settingsOf = ({ model, effort }: Chosen) => ({ model, effort });

export const getAffected = (chosen: Chosen): Promise<Affected[]> => {
  const { bookName, chapters } = scopeOf(chosen);
  return dataOf(
    admin()["batch-explanations"]["impact-preview"].post({
      bookName,
      chapters,
      explanationTypes: chosen.types,
    }),
  );
};

export const createBatch = async (chosen: Chosen) =>
  startedFrom(
    await dataOf(
      admin()["batch-explanations"].post({
        ...scopeOf(chosen),
        ...settingsOf(chosen),
        bibleVersion: chosen.version,
        explanationTypes: chosen.types,
        skipExisting: chosen.skipExisting,
        maxOutputTokens: Number(chosen.maxTokens),
      }),
    ),
  );

export const regenerate = async (chosen: Chosen) =>
  startedFrom(
    await dataOf(
      admin()["batch-explanations"].post({
        ...scopeOf(chosen),
        ...settingsOf(chosen),
        bibleVersion: chosen.version,
        explanationTypes: chosen.types,
        skipExisting: false,
        maxOutputTokens: Number(chosen.maxTokens),
        batchType: "regenerate-book",
      }),
    ),
  );

export const rephrase = async (chosen: Chosen) => {
  const { type, bookName } = scopeOf(chosen);
  return startedFrom(
    await dataOf(
      admin()["batch-rephrase"].post({
        type,
        bookName,
        ...settingsOf(chosen),
        bibleVersion: chosen.version,
        maxOutputTokens: Number(chosen.maxTokens),
      }),
    ),
  );
};

export const translate = async (
  chosen: Chosen,
  source: string,
  target: string,
) =>
  startedFrom(
    await dataOf(
      admin()["batch-translate"].post({
        ...scopeOf(chosen),
        ...settingsOf(chosen),
        source_language_code: source,
        target_language_code: target,
        explanationTypes: chosen.types,
        skipExisting: chosen.skipExisting,
        maxOutputTokens: Number(chosen.maxTokens),
      }),
    ),
  );

export const highlight = async (chosen: Chosen, skipExisting: boolean) => {
  const { type, bookName } = scopeOf(chosen);
  const { data } = await dataOf(
    admin()["batch-auto-highlights"].post({
      type,
      bookName,
      ...settingsOf(chosen),
      skipExisting,
    }),
  );
  return startedFrom(data);
};

const placeOf = ({ category, topic }: TopicBatch, topicField: string) => ({
  category,
  ...(topic ? { [topicField]: topic } : {}),
});

const TRANSLATIONS: Record<string, string> = {
  names: "translate-names",
  explanations: "translate-explanations",
  all: "translate-all",
};

const translateTopics = async (batch: TopicBatch, chosen: Chosen) => {
  const answer = await dataOf(
    admin().topics[TRANSLATIONS[batch.translates]].post({
      ...settingsOf(chosen),
      ...placeOf(batch, "topic_id"),
      source_language_code: batch.source,
      target_language_code: batch.target,
      skip_existing: batch.skipExisting,
      ...(batch.translates === "names"
        ? {}
        : { explanation_types: batch.types }),
    }),
  );
  return answer.batchId || answer.results ? answer : null;
};

const TOPIC_BATCHES: Record<
  string,
  (batch: TopicBatch, chosen: Chosen) => Promise<any>
> = {
  discovery: (_, chosen) =>
    dataOf(admin()["batch-topic-discovery"].post(settingsOf(chosen))),
  references: (batch, chosen) =>
    dataOf(
      admin()["batch-topic-references"].post({
        ...settingsOf(chosen),
        ...placeOf(batch, "topicId"),
        skipExisting: batch.skipExisting,
      }),
    ),
  explanations: (batch, chosen) => {
    const withReferencesIn = (type: string) =>
      batch.types.includes(type) && batch.withReferences.includes(type);
    return dataOf(
      admin()["batch-topic-explanations"].post({
        ...settingsOf(chosen),
        ...placeOf(batch, "topicId"),
        languageCode: batch.language,
        explanationTypes: batch.types,
        includeReferencesInSummary: withReferencesIn("summary"),
        includeReferencesInDetailed: withReferencesIn("detailed"),
        skipExisting: batch.skipExisting,
      }),
    );
  },
  translate: translateTopics,
};

export const createTopicBatch = async (batch: TopicBatch, chosen: Chosen) =>
  startedFrom(await TOPIC_BATCHES[batch.kind](batch, chosen));

export const check = async (batch: Batch): Promise<Now | Summary | null> => {
  if (!isParent(batch)) return getNow(batch);
  const { success, summary } = await dataOf(
    admin()["monitor-bible-batch"][batch.id].post({}),
  );
  if (!success && !summary) throw NOT_DONE;
  return summary ?? null;
};

export const checkAll = () => admin().batches["monitor-all"].post();

export const cancel = async (batch: Batch): Promise<Stopped> => {
  const { success, ...stopped } = await dataOf(
    admin().batch[batch.id].delete(),
  );
  if (!success) throw NOT_DONE;
  return stopped;
};
