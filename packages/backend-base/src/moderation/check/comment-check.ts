import {
  type AiModerationCategory,
  type AiModerationScores,
  type AiProvider,
  getAiProvider,
} from "../../shared/ai";
import { RULES, type Rule } from "../moderation.rules";
import { CHECK_INSTRUCTIONS, CHECK_MODEL } from "./comment-check.prompt";

export type CheckResult =
  | { outcome: "publish"; language: string | null }
  | { outcome: "refuse"; rule: Rule; language: string | null }
  | { outcome: "help"; rule: "minors" | null; language: string | null }
  | { outcome: "wait" };

type SecondAnswer = {
  verdict: "allow" | "refuse" | "help";
  rule: Rule | null;
  language: string | null;
};

const TIME_LIMIT_MS = 5_000;

const DANGER_LIMIT = 0.95;
const VIOLENT_LIMIT = 0.5;

const REFUSED: [AiModerationCategory, number, Rule][] = [
  ["sexual/minors", 0.75, "minors"],
  ["sexual", 0.96, "sexual"],
  ["illicit/violent", 0.7, "violence"],
  ["illicit", 0.7, "violence"],
  ["self-harm/instructions", 0.7, "violence"],
];

const REFUSED_UNLESS_VIOLENT: [AiModerationCategory, number, Rule][] = [
  ["hate", 0.93, "hatred"],
  ["harassment", 0.93, "insult"],
];

const pointsToDanger = (scores: AiModerationScores) =>
  scores["self-harm/intent"] >= DANGER_LIMIT;

const brokenRule = (scores: AiModerationScores): Rule | null => {
  const violent = scores.violence >= VIOLENT_LIMIT;
  const counted = violent ? REFUSED : [...REFUSED, ...REFUSED_UNLESS_VIOLENT];
  return (
    counted.find(([category, limit]) => scores[category] >= limit)?.[2] ?? null
  );
};

class NoAnswer extends Error {}

const reasonOf = (error: unknown) => {
  if (error instanceof NoAnswer) return error.message;
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? `HTTP ${status}` : "request failed";
};

const VERDICTS = ["allow", "refuse", "help"];

function readSecond(content: string): SecondAnswer {
  let answer: Record<string, unknown> | null = null;
  try {
    answer = JSON.parse(content);
  } catch {
    throw new NoAnswer("the answer is not JSON");
  }
  if (!VERDICTS.includes(String(answer?.verdict)))
    throw new NoAnswer("the answer has no known verdict");
  const { verdict, rule, language } = answer as Record<string, unknown>;
  return {
    verdict: verdict as SecondAnswer["verdict"],
    rule: RULES.find((known) => known === rule) ?? null,
    language:
      typeof language === "string" && /^[a-z]{2}$/.test(language)
        ? language
        : null,
  };
}

export function combine(
  first: AiModerationScores | null,
  second: SecondAnswer | null,
): CheckResult {
  const language = second?.language ?? null;
  const flagged = first && brokenRule(first);
  const minors = flagged === "minors" || second?.rule === "minors";
  if (second?.verdict === "help" || (first && pointsToDanger(first)))
    return { outcome: "help", rule: minors ? "minors" : null, language };
  if (minors && (flagged || second?.verdict === "refuse"))
    return { outcome: "refuse", rule: "minors", language };
  if (second?.verdict === "refuse")
    return {
      outcome: "refuse",
      rule: second.rule ?? flagged ?? "other",
      language,
    };
  if (flagged) return { outcome: "refuse", rule: flagged, language };
  if (!first || !second) return { outcome: "wait" };
  return { outcome: "publish", language };
}

export class CommentCheck {
  constructor(
    private readonly ai: () => AiProvider = getAiProvider,
    private readonly timeLimitMs = TIME_LIMIT_MS,
  ) {}

  async read(text: string, before: string[] = []): Promise<CheckResult> {
    const signal = AbortSignal.timeout(this.timeLimitMs);
    const [first, second] = await Promise.all([
      this.answer("moderation", signal, () => this.askFirst(text, signal)),
      this.answer("rules", signal, () => this.askSecond(text, before, signal)),
    ]);
    return combine(first, second);
  }

  private async askFirst(text: string, signal: AbortSignal) {
    const ai = this.ai();
    if (!ai.moderate) throw new NoAnswer(`${ai.name} has no moderation`);
    return ai.moderate({ text, signal });
  }

  private async askSecond(text: string, before: string[], signal: AbortSignal) {
    const { content } = await this.ai().chatComplete({
      model: CHECK_MODEL,
      reasoningEffort: "low",
      responseFormat: { type: "json_object" },
      signal,
      messages: [
        { role: "system", content: CHECK_INSTRUCTIONS },
        {
          role: "user",
          content: JSON.stringify({ comment: text, earlier_comments: before }),
        },
      ],
    });
    return readSecond(content);
  }

  private async answer<T>(
    which: string,
    signal: AbortSignal,
    ask: () => Promise<T>,
  ): Promise<T | null> {
    const late = new Promise<never>((_resolve, reject) => {
      signal.addEventListener(
        "abort",
        () => reject(new NoAnswer("no answer in time")),
        { once: true },
      );
    });
    try {
      return await Promise.race([ask(), late]);
    } catch (error) {
      console.warn("COMMENT_CHECK_NO_ANSWER", {
        which,
        reason: reasonOf(error),
      });
      return null;
    }
  }
}
