import type {
  SeedDevotionals,
  SeedPlan,
  SeedShelf,
} from "database/data/reading-plans/load";
import {
  type PlanNames,
  type TranslatedDevotionals,
  type TranslatedNames,
  englishNames,
  englishShelves,
  madeFrom,
} from "database/data/reading-plans/translations/load";

export const TITLE_LIMIT = 60;

type Reviewed = Pick<
  PlanNames,
  "made_from" | "translator" | "reviewer" | "review"
>;

export function reviewProblems(text: Reviewed, english: string) {
  const problems: string[] = [];
  if (text.made_from !== english)
    problems.push(
      "the English changed since: correct it, or confirm it still says the same",
    );
  if (!text.translator) problems.push("names no translator");
  if (!text.reviewer) problems.push("names no reviewer");
  else if (text.reviewer === text.translator)
    problems.push("was reviewed by its own translator");
  if (text.review !== "ok") problems.push("review is not ok");
  return problems;
}

export function namesProblems(
  { plans, shelves }: { plans: SeedPlan[]; shelves: SeedShelf[] },
  names: TranslatedNames,
  writtenTitles: (plan: SeedPlan) => Map<number, string>,
) {
  const problems: string[] = [];
  const say = (where: string, found: string[]) =>
    problems.push(...found.map((problem) => `${where}: ${problem}`));

  say("shelves", [
    ...shelves
      .filter(({ slug }) => !names.shelves.titles[slug]?.trim())
      .map(({ slug }) => `${slug} has no title`),
    ...Object.keys(names.shelves.titles)
      .filter((slug) => !shelves.some((shelf) => shelf.slug === slug))
      .map((slug) => `no shelf is called ${slug}`),
    ...reviewProblems(names.shelves, englishShelves(shelves)),
  ]);

  for (const [slug, translated] of Object.entries(names.plans)) {
    const plan = plans.find((p) => p.slug === slug);
    if (!plan) {
      say(slug, ["no plan has this slug"]);
      continue;
    }
    const written = writtenTitles(plan);
    const days = new Map(
      Object.entries(translated.days).map(([day, title]) => [
        Number(day),
        title,
      ]),
    );
    say(slug, [
      ...(translated.title.trim() ? [] : ["has no title"]),
      ...(translated.description.trim() ? [] : ["has no description"]),
      ...[...written.keys()]
        .filter((day) => !days.get(day)?.trim())
        .map((day) => `day ${day} has no title`),
      ...[...days.keys()]
        .filter((day) => !written.has(day))
        .map((day) => `day ${day} has no written title in English`),
      ...[translated.title, ...days.values()]
        .filter((title) => title.length > TITLE_LIMIT)
        .map((title) => `"${title}" is longer than ${TITLE_LIMIT} characters`),
      ...reviewProblems(translated, englishNames(plan, [...written.values()])),
    ]);
  }
  return problems;
}

export function devotionalsProblems(
  english: SeedDevotionals[],
  translated: TranslatedDevotionals[],
) {
  const problems: string[] = [];
  for (const { slug, credit, days } of translated) {
    const source = english.find((file) => file.slug === slug);
    if (!source) {
      problems.push(`${slug}: no plan has devotionals under this slug`);
      continue;
    }
    if (credit !== source.credit)
      problems.push(`${slug}: the credit is not ${source.credit}`);
    for (const day of Object.keys(source.days))
      if (!days[day]) problems.push(`${slug} day ${day}: is not translated`);
    for (const [day, text] of Object.entries(days))
      problems.push(
        ...(source.days[day]
          ? reviewProblems(text, madeFrom([source.days[day].text]))
          : ["the plan has no such day"]
        ).map((problem) => `${slug} day ${day}: ${problem}`),
      );
  }
  return problems;
}
