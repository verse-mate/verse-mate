import { bibleVersions } from "../../../utils/bible-versions";
import { testaments } from "../../../utils/testaments";
import { EXPLANATIONS, type Prompt } from "../PromptManagement/promptsAdminApi";
import { languageOf } from "../frame/CodeField";
import { chaptersOf } from "../frame/chapters";
import type { Shown, Trial } from "./playgroundAdminApi";

const KEPT_AT = "versemate_playground_state";

export const MODELS = [
  { key: "gpt-6.1-sol", value: "GPT-6.1 Sol" },
  { key: "gpt-6.1-terra", value: "GPT-6.1 Terra" },
  { key: "gpt-6-luna", value: "GPT-6 Luna" },
];

export const EFFORTS = [
  { key: "low", value: "Low" },
  { key: "medium", value: "Medium" },
  { key: "high", value: "High" },
];

export interface Setup {
  selectedSystemPrompt?: number;
  selectedUserPrompt?: number;
  bookName: string;
  chapterNumber: number;
  bibleVersion: string;
  model: string;
  effort: string;
  maxOutputTokens: string;
  sendChapterContext: boolean;
  translateTo: string;
  drafts: Record<string, string>;
}

const idOf = ({ kind, id }: Pick<Prompt, "kind" | "id">) => `${kind} ${id}`;

const oneOf = (options: { key: string }[], kept: unknown, first: string) =>
  options.find(({ key }) => key === kept)?.key ?? first;

const readKept = () => {
  try {
    return JSON.parse(localStorage.getItem(KEPT_AT) ?? "{}") ?? {};
  } catch {
    return {};
  }
};

const draftsBeforeEachPromptHadItsOwn = (kept: any) => ({
  [`system ${kept.selectedSystemPrompt}`]: kept.editableSystemPrompt ?? "",
  [`user ${kept.selectedUserPrompt}`]:
    kept.selectedPromptType === "translate"
      ? ""
      : kept.editableUserPrompt ?? "",
});

const lines = (text: string) => text.replace(/\r\n/g, "\n");

const isSame = (one: string, other: string) =>
  lines(one).trim() === lines(other).trim();

const changedIn = (drafts: Record<string, string>, prompts: Prompt[]) => {
  const saved = new Map(prompts.map((prompt) => [idOf(prompt), prompt.text]));
  return Object.fromEntries(
    Object.entries(drafts).filter(
      ([key, text]) => text && !isSame(text, saved.get(key) ?? ""),
    ),
  );
};

export function keptSetup(prompts: Prompt[]): Setup {
  const kept = readKept();
  const bookName =
    testaments.find(({ n }) => n === kept.bookName)?.n ?? "Hebrews";
  return {
    selectedSystemPrompt: kept.selectedSystemPrompt,
    selectedUserPrompt: kept.selectedUserPrompt,
    bookName,
    chapterNumber:
      chaptersOf(bookName).find((number) => number === kept.chapterNumber) ?? 1,
    bibleVersion: oneOf(bibleVersions, kept.bibleVersion, "NASB1995"),
    model: oneOf(MODELS, kept.model, "gpt-6.1-sol"),
    effort: oneOf(EFFORTS, kept.effort, "medium"),
    maxOutputTokens: String(kept.maxOutputTokens || 50000),
    sendChapterContext: kept.sendChapterContext === true,
    translateTo: String(kept.translateTo ?? ""),
    drafts: changedIn(
      kept.drafts ?? draftsBeforeEachPromptHadItsOwn(kept),
      prompts,
    ),
  };
}

export function keep(setup: Setup) {
  try {
    localStorage.setItem(KEPT_AT, JSON.stringify(setup));
  } catch {}
}

export interface Written {
  key: string;
  saved: string;
  text: string;
  changed: boolean;
}

const writtenOver = (
  { drafts }: Setup,
  key: string,
  saved: string,
): Written => {
  const text = drafts[key] ?? saved;
  return {
    key,
    saved,
    text,
    changed: !isSame(text, saved),
  };
};

const rankOf = ({ type }: Prompt) =>
  EXPLANATIONS.includes(type)
    ? EXPLANATIONS.indexOf(type)
    : EXPLANATIONS.length;

const chosen = (options: Prompt[], id: number | undefined, first: string) =>
  options.find((prompt) => prompt.id === id) ??
  options.find(({ type, active }) => type === first && active) ??
  options[0];

export function benchOf(setup: Setup, prompts: Prompt[]) {
  const systems = prompts.filter(({ kind }) => kind === "system");
  const system = chosen(systems, setup.selectedSystemPrompt, "system");
  const translates = system?.type === "translate";
  const written = prompts
    .filter(({ kind }) => kind === "user")
    .sort((one, other) => rankOf(one) - rankOf(other));
  const templates = translates
    ? EXPLANATIONS.flatMap(
        (type) => written.find((prompt) => prompt.type === type) ?? [],
      )
    : written;
  const template = chosen(templates, setup.selectedUserPrompt, "summary");
  const shown: Shown | null = EXPLANATIONS.includes(template?.type)
    ? {
        book: setup.bookName,
        chapter: setup.chapterNumber,
        version: setup.bibleVersion,
        type: template.type,
      }
    : null;
  return { systems, system, translates, templates, template, shown };
}

export const promptText = (setup: Setup, prompt: Prompt | undefined) =>
  writtenOver(setup, prompt ? idOf(prompt) : "", prompt?.text ?? "");

export const translatedText = (
  setup: Setup,
  { book, chapter, version, type }: Shown,
  explanation: string,
) =>
  writtenOver(
    setup,
    `translate ${book} ${chapter} ${version} ${type}`,
    explanation,
  );

export const withoutDraft = (setup: Setup, { key }: Written): Setup => ({
  ...setup,
  drafts: Object.fromEntries(
    Object.entries(setup.drafts).filter(([one]) => one !== key),
  ),
});

export const withText = (
  setup: Setup,
  written: Written,
  text: string,
): Setup =>
  lines(text) === lines(written.saved)
    ? withoutDraft(setup, written)
    : { ...setup, drafts: { ...setup.drafts, [written.key]: text } };

export const isWholeNumber = (text: string) => /^0*[1-9]\d*$/.test(text.trim());

export const trialOf = (
  setup: Setup,
  {
    system,
    template,
    translates,
  }: Pick<ReturnType<typeof benchOf>, "system" | "template" | "translates">,
  systemText: string,
  userText: string,
): Trial => ({
  system_prompt: systemText,
  user_prompt: userText,
  prompt_type: system && system.type !== "system" ? system.type : template.type,
  book_name: setup.bookName,
  chapter_number: setup.chapterNumber,
  bible_version: setup.bibleVersion,
  model: setup.model,
  effort: setup.effort,
  send_chapter_context: setup.sendChapterContext,
  max_output_tokens: Number(setup.maxOutputTokens),
  ...(translates
    ? {
        target_language_code: languageOf(setup.translateTo)?.code,
        explanation_type: template.type,
      }
    : {}),
});
