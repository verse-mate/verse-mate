import { api } from "backend-api";

export interface Trial {
  system_prompt: string;
  user_prompt: string;
  prompt_type: string;
  book_name: string;
  chapter_number: number;
  bible_version: string;
  model: string;
  effort: string;
  send_chapter_context: boolean;
  max_output_tokens: number;
  target_language_code?: string;
  explanation_type?: string;
}

export interface Shown {
  book: string;
  chapter: number;
  version: string;
  type: string;
}

const promptsApi = () => (api.admin as any).prompts;

export const run = async (trial: Trial): Promise<string> => {
  const { data, error } = await promptsApi().playground.post(trial);
  if (error) throw error;
  return data.result;
};

export const getActiveExplanation = async ({
  book,
  chapter,
  version,
  type,
}: Shown): Promise<string | null> => {
  const { data, error } = await promptsApi().explanation.existing.get({
    query: {
      book_name: book,
      chapter_number: String(chapter),
      bible_version: version,
      explanation_type: type,
    },
  });
  if (error) throw error;
  return data || null;
};
