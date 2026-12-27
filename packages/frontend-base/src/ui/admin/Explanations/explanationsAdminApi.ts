import { api } from "backend-api";

export interface Language {
  language_code: string;
  name: string;
  native_name: string;
}

export interface Explanation {
  explanation_id: number;
  type: string;
  explanation: string;
  is_active: boolean;
  created_by_admin: boolean;
  version: number;
  created_at: string;
  language_code: string;
}

export interface ExplanationPage {
  explanations: Explanation[];
  total: number;
}

export interface Place {
  isBibleBatch: boolean;
  languageCode: string;
  bookName?: string;
  chapter: number | "all";
}

export const PAGE = 50;

const explanationsApi = () => (api.admin as any).explanations;

const dataOf = async (request: Promise<{ data: any; error: unknown }>) => {
  const { data, error } = await request;
  if (error) throw error;
  return data;
};

export const getLanguages = (): Promise<Language[]> =>
  dataOf(explanationsApi().languages.get());

export const refreshLanguageStats = () =>
  explanationsApi()["refresh-language-stats"].post({});

export const getExplanations = (
  { isBibleBatch, chapter, ...place }: Place,
  page: number,
): Promise<ExplanationPage> =>
  dataOf(
    explanationsApi().get({
      query: {
        ...place,
        isBibleBatch: String(isBibleBatch),
        chapter: String(chapter),
        limit: String(PAGE),
        offset: String((page - 1) * PAGE),
      },
    }),
  );

export const deleteInactive = async (place: Place): Promise<number> =>
  (await dataOf(explanationsApi().inactive.delete(place))).deletedCount;

export const setDefaultAsActive = async (place: Place): Promise<number> =>
  (await dataOf(explanationsApi()["set-defaults-active"].post(place)))
    .activatedCount;

export const setActiveAsDefault = async (place: Place): Promise<number> =>
  (await dataOf(explanationsApi()["set-active-as-default"].post(place)))
    .promotedCount;

export const setVersionAsActive = async (
  place: Place,
  version: number,
): Promise<number> =>
  (
    await dataOf(
      explanationsApi()["set-specific-version-active"].post({
        ...place,
        version,
      }),
    )
  ).updatedCount;
