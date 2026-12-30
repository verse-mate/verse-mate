import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { type Kysely, sql } from "kysely";
import type Database from "../../../src/models/Database";
import type { SeedPlan, SeedShelf } from "../load";

type Db = Pick<Kysely<Database>, "selectFrom" | "insertInto" | "updateTable">;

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

export type TranslatedDevotionals = {
  slug: string;
  credit: string;
  days: Record<string, Reviewed & { text: string }>;
};

export type QuotedBible = {
  name: string;
  licence: string;
  licence_page: string;
  licence_text: string;
  read_on: string;
  file: string;
  sha256: string;
  verses: Record<string, string>;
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

export const loadQuotedBible = (language: string): QuotedBible =>
  JSON.parse(
    readFileSync(path.join(import.meta.dir, language, "bible.json"), "utf8"),
  );

export function loadTranslatedDevotionals(
  language: string,
): TranslatedDevotionals[] {
  const directory = path.join(import.meta.dir, language, "devotionals");
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => ({
      ...JSON.parse(readFileSync(path.join(directory, file), "utf8")),
      slug: path.basename(file, ".json"),
    }));
}

export async function publishDevotionals(
  db: Db,
  language: string,
  slugs: string[],
  files = loadTranslatedDevotionals(language),
) {
  const planIds = await idsOf(db, slugs);
  for (const slug of slugs) {
    const file = files.find((translated) => translated.slug === slug);
    if (!file) throw new Error(`${slug} has no devotionals in ${language}`);
    const plan_id = planIds(slug);
    await db
      .insertInto("reading_plan_day_texts")
      .values(
        Object.entries(file.days).map(([day, { text }]) => ({
          plan_id,
          day_number: Number(day),
          language_code: language,
          devotional_text: text,
        })),
      )
      .onConflict((oc) =>
        oc
          .columns(["plan_id", "day_number", "language_code"])
          .doUpdateSet({ devotional_text: sql`excluded.devotional_text` }),
      )
      .execute();
  }
}

export async function takeBackDevotionals(
  db: Db,
  language: string,
  slugs: string[],
) {
  await db
    .updateTable("reading_plan_day_texts")
    .set({ devotional_text: null })
    .where("language_code", "=", language)
    .where("plan_id", "in", (eb) =>
      eb
        .selectFrom("reading_plans")
        .select("plan_id")
        .where("slug", "in", slugs),
    )
    .execute();
}

export async function publishNames(
  db: Db,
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

async function idsOf(db: Db, slugs: string[]) {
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
