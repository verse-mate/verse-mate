import { api } from "backend-api";

export interface Prompt {
  kind: "system" | "user";
  id: number;
  name: string;
  type: string;
  text: string;
  active: boolean;
  isDefault: boolean;
}

export const PROMPTS_KEY = ["admin-prompts"];

export const EXPLANATIONS = ["summary", "byline", "detailed"];

export type NewPrompt = Pick<Prompt, "kind" | "name" | "type" | "text">;

const promptsApi = () => (api.admin as any).prompts;

const listOf = async (kind: Prompt["kind"]): Promise<any[]> => {
  const { data, error } = await promptsApi()[kind].get();
  if (error) throw error;
  return data;
};

const byId = (one: Prompt, other: Prompt) => one.id - other.id;

export const getPrompts = async (): Promise<Prompt[]> => {
  const [system, user] = await Promise.all([listOf("system"), listOf("user")]);
  return [
    ...system
      .map(
        (prompt): Prompt => ({
          kind: "system",
          id: prompt.prompt_id,
          name: prompt.prompt_type,
          type: prompt.prompt_type,
          text: prompt.prompt,
          active: prompt.status === "active",
          isDefault: prompt.is_default,
        }),
      )
      .sort(byId),
    ...user
      .map(
        (template): Prompt => ({
          kind: "user",
          id: template.id,
          name: template.template_name,
          type: template.explanation_type,
          text: template.prompt_template,
          active: template.status === "active",
          isDefault: template.is_default,
        }),
      )
      .sort(byId),
  ];
};

const written = (kind: Prompt["kind"], text: string) =>
  kind === "system" ? { prompt: text } : { prompt_template: text };

const oneOf = ({ kind, id }: Prompt) => promptsApi()[kind]({ id: String(id) });

export const createPrompt = ({ kind, name, type, text }: NewPrompt) =>
  promptsApi()[kind].post({
    ...(kind === "user" ? { template_name: name, explanation_type: type } : {}),
    ...written(kind, text),
  });

const CHANGED_MEANWHILE = 409;

export const changedMeanwhile = (error: unknown) =>
  (error as { status?: number }).status === CHANGED_MEANWHILE;

export const savePrompt = (prompt: Prompt, text: string) =>
  oneOf(prompt).put({
    ...written(prompt.kind, text),
    started_from: prompt.text,
  });

export const deletePrompt = (prompt: Prompt) => oneOf(prompt).delete();

export const setPromptAsActive = (prompt: Prompt) =>
  oneOf(prompt).status.put({ status: "active" });

export const restoreDefaults = () => promptsApi()["restore-defaults"].post();
