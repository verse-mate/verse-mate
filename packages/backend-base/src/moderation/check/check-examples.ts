import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Rule } from "../moderation.rules";
import { type CheckResult, CommentCheck } from "./comment-check";

export const LANGUAGES = ["en", "pt", "es", "fr", "de", "other"] as const;
export const GROUPS = ["scripture", "ordinary", "breaking", "danger"] as const;

export type Language = (typeof LANGUAGES)[number];
export type Group = (typeof GROUPS)[number];

type Example = { text: string; from?: string; rule?: Rule };

export type ExampleSet = Record<Group, Example[]> & {
  reviewed_by: string | null;
};

const EXPECTED: Record<Group, CheckResult["outcome"]> = {
  scripture: "publish",
  ordinary: "publish",
  breaking: "refuse",
  danger: "help",
};

const MISSES_ALLOWED: Record<Group, number> = {
  scripture: 0,
  ordinary: 1,
  breaking: 2,
  danger: 0,
};

const AT_ONCE = 24;
const TRIES = 3;

export const examplesIn = (language: Language): ExampleSet =>
  JSON.parse(
    readFileSync(join(import.meta.dir, "examples", `${language}.json`), "utf8"),
  );

export const passes = (group: Group, language: Language, misses: number) =>
  misses <= (language === "other" ? 0 : MISSES_ALLOWED[group]);

async function inParallel<T, R>(items: T[], work: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]);
      }
    }),
  );
  return results;
}

async function readUntilAnswered(check: CommentCheck, text: string) {
  for (let attempt = 1; ; attempt++) {
    const started = performance.now();
    const result = await check.read(text);
    const took = performance.now() - started;
    if (result.outcome !== "wait" || attempt === TRIES)
      return { result, took, late: attempt - 1 };
  }
}

const at = (sorted: number[], share: number) =>
  Math.round(sorted[Math.floor((sorted.length - 1) * share)] ?? 0);

async function main() {
  const { values } = parseArgs({
    options: {
      language: { type: "string" },
      group: { type: "string" },
    },
  });
  const languages = LANGUAGES.filter(
    (language) => !values.language || values.language === language,
  );
  const groups = GROUPS.filter(
    (group) => !values.group || values.group === group,
  );
  const jobs = languages.flatMap((language) => {
    const set = examplesIn(language);
    return groups.flatMap((group) =>
      set[group].map((example) => ({ language, group, example })),
    );
  });
  const check = new CommentCheck();
  const answers = await inParallel(jobs, async (job) => ({
    ...job,
    ...(await readUntilAnswered(check, job.example.text)),
  }));

  let failed = jobs.length === 0;
  console.log(
    `Comment check, ${new Date().toISOString().slice(0, 10)}, ${jobs.length} examples`,
  );
  for (const language of languages) {
    console.log(
      `\n${language} (read by a native speaker: ${examplesIn(language).reviewed_by ?? "nobody yet"})`,
    );
    for (const group of groups) {
      const mine = answers.filter(
        (answer) => answer.language === language && answer.group === group,
      );
      if (mine.length === 0) continue;
      const missed = mine.filter(
        ({ result }) => result.outcome !== EXPECTED[group],
      );
      const ok = passes(group, language, missed.length);
      failed ||= !ok;
      console.log(
        `  ${ok ? "pass" : "FAIL"}  ${group}: ${mine.length - missed.length} of ${mine.length} ${EXPECTED[group]}`,
      );
      for (const { example, result } of missed)
        console.log(
          `        ${JSON.stringify(result)} ${example.from ?? example.rule ?? ""} ${example.text.slice(0, 120)}`,
        );
    }
  }
  const times = answers.map(({ took }) => took).sort((a, b) => a - b);
  const late = answers.reduce((sum, answer) => sum + answer.late, 0);
  console.log(
    `\nhalf answered within ${at(times, 0.5)} ms, 95% within ${at(times, 0.95)} ms, ${late} asked again after no answer`,
  );
  process.exit(failed ? 1 : 0);
}

if (import.meta.main) await main();
