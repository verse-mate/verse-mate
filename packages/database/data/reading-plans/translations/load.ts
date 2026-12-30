import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Kysely } from "kysely";
import type Database from "../../../src/models/Database";
import type { SeedPlan, SeedShelf } from "../load";

type Reviewed = {
  made_from: string;
  translator: string;
  reviewer?: string;
  review?: string;
};

export type PlanNames = Reviewed & {
  title: string;
  description: string;
  days: Record<string, string>;
};

export type TranslatedNames = {
  shelves: Reviewed & { titles: Record<string, string> };
  plans: Record<string, PlanNames>;
};

export function madeFrom(english: string[]) {
  return createHash("sha256")
    .update(JSON.stringify(english))
    .digest("hex")
    .slice(0, 16);
}

export const englishNames = (plan: SeedPlan, writtenTitles: string[]) =>
  madeFrom([plan.title, plan.description, ...writtenTitles]);

export const englishShelves = (shelves: SeedShelf[]) =>
  madeFrom(shelves.flatMap(({ slug, title }) => [slug, title]));

export function loadTranslatedNames(language: string): TranslatedNames {
  return JSON.parse(
    readFileSync(path.join(import.meta.dir, language, "names.json"), "utf8"),
  );
}

export async function publishNames(
  db: Kysely<Database>,
  language: string,
  { plans, shelves } = loadTranslatedNames(language),
) {
  const planIds = await idsOf(db, Object.keys(plans));
  for (const [slug, { title, description, days }] of Object.entries(plans)) {
    const plan_id = planIds(slug);
    await db
      .insertInto("reading_plan_texts")
      .values({ plan_id, language_code: language, title, description })
      .onConflict((oc) =>
        oc
          .columns(["plan_id", "language_code"])
          .doUpdateSet({ title, description }),
      )
      .execute();
    await db
      .updateTable("reading_plan_day_texts")
      .set({ title: null })
      .where("plan_id", "=", plan_id)
      .where("language_code", "=", language)
      .execute();
    for (const [day, dayTitle] of Object.entries(days))
      await db
        .insertInto("reading_plan_day_texts")
        .values({
          plan_id,
          day_number: Number(day),
          language_code: language,
          title: dayTitle,
        })
        .onConflict((oc) =>
          oc
            .columns(["plan_id", "day_number", "language_code"])
            .doUpdateSet({ title: dayTitle }),
        )
        .execute();
  }
  for (const [slug, title] of Object.entries(shelves.titles)) {
    const { shelf_id } = await db
      .selectFrom("reading_plan_shelves")
      .select("shelf_id")
      .where("slug", "=", slug)
      .executeTakeFirstOrThrow();
    await db
      .insertInto("reading_plan_shelf_texts")
      .values({ shelf_id, language_code: language, title })
      .onConflict((oc) =>
        oc.columns(["shelf_id", "language_code"]).doUpdateSet({ title }),
      )
      .execute();
  }
}

async function idsOf(db: Kysely<Database>, slugs: string[]) {
  const rows = await db
    .selectFrom("reading_plans")
    .select(["slug", "plan_id"])
    .where("slug", "in", slugs)
    .execute();
  const ids = new Map(rows.map((row) => [row.slug, row.plan_id]));
  return (slug: string) => {
    const id = ids.get(slug);
    if (id === undefined) throw new Error(`No reading plan is called ${slug}`);
    return id;
  };
}
