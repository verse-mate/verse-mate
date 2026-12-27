import { api } from "backend-api";

export interface ExplanationAudio {
  audio_id: string | null;
  explanation_id: number;
  book_id: number;
  chapter_number: number;
  explanation_type: string;
  language_code: string;
  audio_language: string | null;
  voice: string | null;
  duration_seconds: number | null;
  generated_at: string | null;
  tts_provider: string | null;
  tts_model: string | null;
  content_hash: string | null;
  status: "current" | "stale" | "missing" | "failed";
}

export interface AudioList {
  rows: ExplanationAudio[];
  total: number;
}

export interface AudioFilters {
  language: string;
  stale: boolean;
}

export type WhichAudios =
  | { explanationIds: number[]; voice?: string; language?: string }
  | { filters: { languageCode?: string; isStale?: true } };

const audioApi = () => (api.admin as any).explanations.audio;

export const getAudios = async ({
  language,
  stale,
}: AudioFilters): Promise<AudioList> => {
  const { data, error } = await audioApi().get({
    query: {
      ...(language ? { language } : {}),
      ...(stale ? { isStale: "true" } : {}),
    },
  });
  if (error) throw error;
  return data;
};

export const regenerateAudios = (
  which: WhichAudios,
): Promise<{ data: { job_count: number }; error: unknown }> =>
  audioApi().regenerate.post(which);

export const deleteAudio = (audioId: string) => audioApi()[audioId].delete();
