import { stitchBylineChunks } from "../../shared/byline-chunking";

export class NotSaved extends Error {}

interface Answer {
  id: string;
  text?: string;
  problem?: string;
}

interface Part {
  chunkIndex: number;
  text: string;
}

export const NOTHING_WRITTEN = "nothing was written.";
const CUT_SHORT = "it was cut short.";

export const jsonIn = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const textIn = (response: any): string | undefined => {
  if (response?.status_code !== 200) return undefined;
  if (response.body?.output_text) return response.body.output_text;
  const output = Array.isArray(response.body?.output)
    ? response.body.output
    : [];
  return output
    .flatMap((item: any) => (Array.isArray(item?.content) ? item.content : []))
    .find(({ text }: any) => typeof text === "string" && text)?.text;
};

export function readAnswers(jsonl: string) {
  const answers: Answer[] = [];
  const failures: string[] = [];
  let inputTokens = 0;
  let outputTokens = 0;

  const lines = jsonl.split("\n").filter((line) => line.trim());
  if (lines.length === 0) failures.push("The file OpenAI wrote is empty.");
  for (const line of lines) {
    const answer = jsonIn(line);
    if (!answer) {
      failures.push("One answer could not be read.");
      continue;
    }
    inputTokens += answer.response?.body?.usage?.input_tokens ?? 0;
    outputTokens += answer.response?.body?.usage?.output_tokens ?? 0;
    const id = String(answer.custom_id);
    answers.push(
      answer.response?.body?.status === "incomplete"
        ? { id, problem: CUT_SHORT }
        : { id, text: textIn(answer.response) },
    );
  }
  return { answers, failures, inputTokens, outputTokens };
}

export function joinParts(answers: Answer[]): Answer[] {
  const whole: Answer[] = [];
  const inParts = new Map<string, { total: number; parts: Part[] }>();
  for (const answer of answers) {
    const [id, place] = answer.id.split("|chunk|");
    if (!place) {
      whole.push(answer);
      continue;
    }
    const [chunkIndex, total] = place.split("|of|").map(Number);
    const parts = inParts.get(id)?.parts ?? [];
    if (answer.text) parts.push({ chunkIndex, text: answer.text });
    inParts.set(id, { total, parts });
  }
  for (const [id, { total, parts }] of inParts)
    whole.push(
      parts.length < total
        ? {
            id,
            problem: `only ${parts.length} of ${total} parts were written.`,
          }
        : { id, text: stitchBylineChunks(parts) },
    );
  return whole;
}

export const topicsIn = ({ id, text, problem }: Answer): Answer[] => {
  if (!text) return [{ id, problem }];
  const found = jsonIn(text);
  return Array.isArray(found)
    ? found.map((topic) => ({
        id: String(topic?.name || "A topic"),
        text: JSON.stringify(topic),
      }))
    : [{ id, problem: "what was written is not a list of topics." }];
};

const TOPIC_ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;

export const topicIn = (id: string) => id.match(TOPIC_ID)?.[0];

export const placeIn = (id: string) => {
  const [kind, book, chapter, type] = id.split("|");
  if (kind === "study") return `${book} ${chapter}`;
  if (kind === "translate" || kind === "rephrase")
    return `${book} ${chapter}, ${type}`;
  return id.match(/^auto-highlight-\d+-(.+)-\d+$/)?.[1];
};

const nameAndDescriptionInJson = (text: string) => {
  const found = jsonIn(text);
  return {
    name: typeof found?.name === "string" ? found.name.trim() : "",
    description:
      typeof found?.description === "string" ? found.description.trim() : null,
  };
};

export function topicNameIn(text: string) {
  const { name, description } = nameAndDescriptionInJson(text);
  if (name) return { name, description };

  const labelled = text.match(/^\s*Name\s*:\s*(.+?)\s*(?:\r?\n|$)/i)?.[1];
  if (labelled)
    return {
      name: labelled.trim(),
      description:
        text.match(/^\s*Description\s*:\s*([\s\S]*?)$/im)?.[1]?.trim() ||
        description,
    };

  const [first, ...rest] = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return first
    ? { name: first, description: rest.join("\n") || description }
    : null;
}
