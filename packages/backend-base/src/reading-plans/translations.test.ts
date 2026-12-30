import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  type SeedPlan,
  loadReadingPlanSeed,
} from "database/data/reading-plans/load";
import {
  type TranslatedNames,
  loadTranslatedNames,
} from "database/data/reading-plans/translations/load";
import {
  down,
  up,
} from "database/migrations/20261230180100-spanish-plan-names";
import shared from "../shared/shared.plugin";
import { passagesTitle } from "./passage-label";
import { PLAN_LANGUAGES } from "./plan-language";
import { namesProblems } from "./translation-check";

const TRANSLATIONS_HASH_AT_MIGRATION =
  "70d38d2c1114b623f51d2d46ee2b9bf875a98a9d32ed9709f1c68f360ed70e28";

const conn = shared.store.db.getOrCreateConnection();
const seed = loadReadingPlanSeed();
const directory = path.dirname(
  Bun.resolveSync(
    "database/data/reading-plans/translations/load",
    import.meta.dir,
  ),
);

const bookNames = async () =>
  new Map(
    (await conn.selectFrom("books").select(["book_id", "name"]).execute()).map(
      (book) => [book.book_id, book.name],
    ),
  );

async function writtenTitles() {
  const books = await bookNames();
  return (plan: SeedPlan) =>
    new Map(
      plan.days
        .filter(
          (day) =>
            day.title !==
            passagesTitle(
              day.segments.map((segment) => ({
                verse_start: null,
                verse_end: null,
                ...segment,
                book_name: books.get(segment.book_id) ?? "",
              })),
            ),
        )
        .map((day) => [day.day_number, day.title]),
    );
}

const problemsOf = async (names: TranslatedNames) =>
  namesProblems(seed, names, await writtenTitles());

describe("the translated names", () => {
  it.each(Object.keys(PLAN_LANGUAGES))(
    "are complete, reviewed and made from today's English: %s",
    async (language) => {
      const names = loadTranslatedNames(language);
      expect(await problemsOf(names)).toEqual([]);
      expect(Object.keys(names.plans).sort()).toEqual(
        seed.plans.map((plan) => plan.slug).sort(),
      );
    },
  );

  it("cover the 52 written day titles", async () => {
    const written = await writtenTitles();
    const { plans } = loadTranslatedNames("es");
    expect(seed.plans.flatMap((plan) => [...written(plan)])).toHaveLength(52);
    expect(
      Object.values(plans).flatMap((plan) => Object.keys(plan.days)),
    ).toHaveLength(52);
  });

  it("match the files the latest migration applied", () => {
    const hash = createHash("sha256");
    for (const file of (readdirSync(directory, { recursive: true }) as string[])
      .filter((name) => name.endsWith(".json"))
      .sort())
      hash
        .update(file)
        .update("\0")
        .update(readFileSync(path.join(directory, file)));
    expect(
      hash.digest("hex"),
      "The translated texts changed after the migration that writes them. Databases that already ran it keep the old text: write a new migration that applies the change, then update TRANSLATIONS_HASH_AT_MIGRATION.",
    ).toBe(TRANSLATIONS_HASH_AT_MIGRATION);
  });
});

describe("the check of translated names", () => {
  const change = (
    edit: (names: TranslatedNames) => void,
  ): Promise<string[]> => {
    const names = structuredClone(loadTranslatedNames("es"));
    edit(names);
    return problemsOf(names);
  };

  it.each<[string, (names: TranslatedNames) => void, string]>([
    [
      "a written day title that is missing",
      ({ plans }) => {
        plans.hope.days["2"] = "";
      },
      "hope: day 2 has no title",
    ],
    [
      "a title for a day named by its passages",
      ({ plans }) => {
        plans["romans-in-16-days"].days["1"] = "Romanos";
      },
      "romans-in-16-days: day 1 has no written title in English",
    ],
    [
      "a title too long",
      ({ plans }) => {
        plans.hope.title = "E".repeat(61);
      },
      `hope: "${"E".repeat(61)}" is longer than 60 characters`,
    ],
    [
      "a reviewer who translated it",
      ({ plans }) => {
        plans.hope.reviewer = plans.hope.translator;
      },
      "hope: was reviewed by its own translator",
    ],
    [
      "a text nobody reviewed",
      ({ plans }) => {
        plans.hope.reviewer = undefined;
      },
      "hope: names no reviewer",
    ],
    [
      "a flagged text",
      ({ shelves }) => {
        shelves.review = "flagged";
      },
      "shelves: review is not ok",
    ],
    [
      "an English text corrected since",
      ({ plans }) => {
        plans.hope.made_from = "0000000000000000";
      },
      "hope: the English changed since: correct it, or confirm it still says the same",
    ],
    [
      "a plan that does not exist",
      ({ plans }) => {
        plans.nope = plans.hope;
      },
      "nope: no plan has this slug",
    ],
  ])("refuses %s", async (_, edit, problem) => {
    expect(await change(edit)).toEqual([problem]);
  });
});

describe("the migration that writes the Spanish names", () => {
  it("takes them back and writes them again, and touches no reader's plan", async () => {
    const undo = new Error("undo");
    const spanish = async (on: typeof conn) =>
      Number(
        (
          await on
            .selectFrom("reading_plan_texts")
            .select((eb) => eb.fn.countAll().as("n"))
            .where("language_code", "=", "es")
            .executeTakeFirstOrThrow()
        ).n,
      );
    await conn
      .transaction()
      .execute(async (trx) => {
        await down(trx);
        expect(await spanish(trx as unknown as typeof conn)).toBe(0);
        await up(trx);
        await up(trx);
        expect(await spanish(trx as unknown as typeof conn)).toBe(15);
        throw undo;
      })
      .catch((error) => {
        if (error !== undo) throw error;
      });
    expect(await spanish(conn)).toBe(15);
  });
});
