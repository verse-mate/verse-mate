import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  type SeedPlan,
  loadReadingPlanSeed,
} from "database/data/reading-plans/load";
import {
  type TranslatedNames,
  loadTranslatedDevotionals,
  loadTranslatedNames,
  publishNames,
} from "database/data/reading-plans/translations/load";
import * as tables from "database/migrations/20261230180000-reading-plan-texts-by-language";
import * as names from "database/migrations/20261230180100-spanish-plan-names";
import * as threeShortPlans from "database/migrations/20261230190000-spanish-devotionals-of-three-short-plans";
import * as holyWeekAndAdvent from "database/migrations/20261231120000-spanish-devotionals-of-holy-week-and-advent";
import * as sixPlans from "database/migrations/20261231130000-spanish-devotionals-of-six-plans";
import * as newTestament from "database/migrations/20261231140000-spanish-devotionals-of-new-testament-in-90-days";
import * as bibleIn90Days from "database/migrations/20261231150000-spanish-devotionals-of-bible-in-90-days";
import * as bibleInAYear from "database/migrations/20261231160000-spanish-devotionals-of-bible-in-a-year";
import * as hopeQuestions from "database/migrations/20261231165000-clearer-spanish-questions-in-hope";
import * as mcheyne from "database/migrations/20261231170000-spanish-devotionals-of-mcheyne";
import * as forgivenessReading from "database/migrations/20261231180000-spanish-reading-of-forgiving-as-just";
import * as followTheVerse from "database/migrations/20261231200000-spanish-devotionals-follow-the-verse";
import { sql } from "kysely";
import { FEATURE_FLAGS } from "../feature-flags/feature-flags.registry";
import { pinFlag } from "../feature-flags/feature-flags.test-helpers";
import { forgetPeople, signedIn } from "../moderation/moderation.test-helpers";
import shared from "../shared/shared.plugin";
import { passagesTitle } from "./passage-label";
import { PLAN_LANGUAGES } from "./plan-language";
import { namesProblems } from "./translation-check";

const TRANSLATIONS_HASH_AT_MIGRATION =
  "550cb43ded311c29c5247797cb0769ddff097a0621e05f5abb90145881d74906";

const PLANS_OF_THE_FIRST_RELEASE = [
  "acts-in-28-days",
  "advent",
  "anxiety-and-peace",
  "bible-in-90-days",
  "bible-in-a-year",
  "forgiveness",
  "gospels-in-30-days",
  "holy-week",
  "hope",
  "john-in-21-days",
  "mcheyne",
  "new-testament-in-90-days",
  "proverbs-in-31-days",
  "psalms-in-30-days",
  "romans-in-16-days",
];

const conn = shared.store.db.getOrCreateConnection();
type Conn = typeof conn;
type Trx = Parameters<typeof names.up>[0];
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
      expect(Object.keys(names.plans)).toEqual(
        expect.arrayContaining(PLANS_OF_THE_FIRST_RELEASE),
      );
    },
  );

  it("match the files the latest migration applied", () => {
    const hash = createHash("sha256");
    for (const file of (readdirSync(directory, { recursive: true }) as string[])
      .filter(
        (name) =>
          name.endsWith(".json") && path.basename(name) !== "bible.json",
      )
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

  it("accepts a plan that is in English only", async () => {
    expect(
      await change(({ plans }) => {
        Reflect.deleteProperty(plans, "hope");
      }),
    ).toEqual([]);
  });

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
      "a shelf that does not exist",
      ({ shelves }) => {
        shelves.titles.nope = "Nada";
      },
      "shelves: no shelf is called nope",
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

describe("the migrations of the texts by language", () => {
  const devotionals = [
    threeShortPlans,
    holyWeekAndAdvent,
    sixPlans,
    newTestament,
    bibleIn90Days,
    bibleInAYear,
    hopeQuestions,
    mcheyne,
    forgivenessReading,
    followTheVerse,
  ];
  const inSpanish = async (on: Conn) =>
    Promise.all(
      (
        [
          "reading_plan_texts",
          "reading_plan_day_texts",
          "reading_plan_shelf_texts",
        ] as const
      ).map((table) =>
        on
          .selectFrom(table)
          .selectAll()
          .where("language_code", "=", "es")
          .orderBy(sql`1, 2`)
          .execute(),
      ),
    );
  const progressOf = async (on: Conn, userId: string) => ({
    runs: await on
      .selectFrom("user_reading_plans")
      .selectAll()
      .where("user_id", "=", userId)
      .execute(),
    ticks: await on
      .selectFrom("user_reading_plan_progress as tick")
      .innerJoin("user_reading_plans as run", (join) =>
        join.onRef("run.subscription_id", "=", "tick.subscription_id"),
      )
      .selectAll("tick")
      .where("run.user_id", "=", userId)
      .orderBy("tick.position")
      .execute(),
    days: await on
      .selectFrom("user_reading_days")
      .selectAll()
      .where("user_id", "=", userId)
      .execute(),
  });
  const undone = async (work: (trx: Trx) => Promise<void>) => {
    const undo = new Error("undo");
    await conn
      .transaction()
      .execute(async (trx) => {
        await work(trx);
        throw undo;
      })
      .catch((error) => {
        if (error !== undo) throw error;
      });
  };

  afterEach(forgetPeople);

  it("go back and forward with a reader's ticks, days and dates as they were", async () => {
    const reader = await signedIn({ firstName: "Eva", lastName: "Lima" });
    await pinFlag(conn, FEATURE_FLAGS.READING_PLANS, reader.id);
    const today = new Date().toISOString().slice(0, 10);
    const started = await reader.call("POST", "/reading-plans/me?lang=es", {
      slug: "hope",
      today,
    });
    for (const position of [0, 1])
      await reader.call(
        "PUT",
        `/reading-plans/me/${started.body.run.subscription_id}/progress`,
        { day_number: 1, position, completed: true, today },
      );
    const spanish = await inSpanish(conn);
    const progress = await progressOf(conn, reader.id);
    expect(progress.ticks).toHaveLength(2);
    expect(progress.days).toHaveLength(1);
    await undone(async (trx) => {
      for (const release of devotionals.toReversed()) await release.down(trx);
      const [, days] = await inSpanish(trx);
      expect(days.filter((day) => day.title)).toHaveLength(52);
      expect(days.filter((day) => day.devotional_text)).toEqual([]);
      await names.down(trx);
      expect((await inSpanish(trx)).flat()).toEqual([]);
      await tables.down(trx);
      expect(await progressOf(trx, reader.id)).toEqual(progress);
      await tables.up(trx);
      await names.up(trx);
      for (const release of devotionals) await release.up(trx);
      expect(await inSpanish(trx)).toEqual(spanish);
      expect(await progressOf(trx, reader.id)).toEqual(progress);
    });
  });

  it.each([
    { plans: ["hope", "forgiveness"], releases: devotionals.slice(1) },
    {
      plans: [
        "advent",
        "bible-in-90-days",
        "bible-in-a-year",
        "mcheyne",
        "new-testament-in-90-days",
      ],
      releases: [followTheVerse],
    },
  ])(
    "correct the old texts of a database that already published $plans",
    async ({ plans, releases }) => {
      const spanish = await inSpanish(conn);
      await undone(async (trx) => {
        await trx
          .updateTable("reading_plan_day_texts")
          .set({ devotional_text: "# Viejo" })
          .where("language_code", "=", "es")
          .where("plan_id", "in", (eb) =>
            eb
              .selectFrom("reading_plans")
              .select("plan_id")
              .where("slug", "in", plans),
          )
          .execute();
        expect(await inSpanish(trx)).not.toEqual(spanish);
        for (const release of releases) await release.up(trx);
        expect(await inSpanish(trx)).toEqual(spanish);
      });
    },
  );

  it("published every devotional the files hold", async () => {
    const stored = await conn
      .selectFrom("reading_plan_day_texts as day")
      .innerJoin("reading_plans as plan", "plan.plan_id", "day.plan_id")
      .select(["plan.slug", "day.day_number", "day.devotional_text"])
      .where("day.language_code", "=", "es")
      .where("day.devotional_text", "is not", null)
      .execute();
    expect(
      new Map(
        stored.map((day) => [
          `${day.slug} ${day.day_number}`,
          day.devotional_text,
        ]),
      ),
    ).toEqual(
      new Map(
        loadTranslatedDevotionals("es").flatMap(({ slug, days }) =>
          Object.entries(days).map(([day, { text }]) => [
            `${slug} ${day}`,
            text,
          ]),
        ),
      ),
    );
  });

  it("correct a name without touching the day's devotional, and drop a title no longer written", async () => {
    await undone(async (trx) => {
      const day = () =>
        trx
          .selectFrom("reading_plan_day_texts as day")
          .innerJoin("reading_plans as plan", "plan.plan_id", "day.plan_id")
          .select(["day.title", "day.devotional_text"])
          .where("plan.slug", "=", "hope")
          .where("day.language_code", "=", "es")
          .where("day.day_number", "in", [1, 2])
          .orderBy("day.day_number")
          .execute();
      await trx
        .updateTable("reading_plan_day_texts")
        .set({ devotional_text: "# Prueba" })
        .where("language_code", "=", "es")
        .execute();
      const corrected = structuredClone(loadTranslatedNames("es"));
      corrected.plans.hope.title = "Esperanza viva";
      corrected.plans.hope.days = { "2": "Otro título" };
      await publishNames(trx, "es", corrected);
      expect(await day()).toEqual([
        { title: null, devotional_text: "# Prueba" },
        { title: "Otro título", devotional_text: "# Prueba" },
      ]);
      expect(
        await trx
          .selectFrom("reading_plan_texts")
          .select("title")
          .where("title", "=", "Esperanza viva")
          .execute(),
      ).toHaveLength(1);
    });
  });
});
