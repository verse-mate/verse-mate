import { describe, expect, it } from "bun:test";
import { loadReadingPlanSeed } from "database/data/reading-plans/load";
import shared from "../shared/shared.plugin";
import { passageLabel, passagesTitle } from "./passage-label";
import { PLAN_LANGUAGES, devotionalLabel } from "./plan-language";

const conn = shared.store.db.getOrCreateConnection();

async function daysOf(language?: string) {
  const books = new Map(
    (await conn.selectFrom("books").select(["book_id", "name"]).execute()).map(
      (book) => [book.book_id, book.name],
    ),
  );
  return loadReadingPlanSeed().plans.flatMap((plan) =>
    plan.days.map((day) => {
      const passages = day.segments.map((segment) => ({
        verse_start: null,
        verse_end: null,
        ...segment,
        book_name: books.get(segment.book_id) ?? "",
      }));
      return {
        where: `${plan.slug} ${day.day_number}`,
        title: day.title,
        built: passagesTitle(passages),
        shown: passagesTitle(passages, language),
        labels: passages.map((passage) => passageLabel(passage, language)),
      };
    }),
  );
}

describe("titles and labels made from a day's passages", () => {
  it("are the English titles of 1,066 of the 1,118 days, to the letter", async () => {
    const days = await daysOf();
    expect(days).toHaveLength(1118);
    expect(days.filter((day) => day.title === day.built)).toHaveLength(1066);
  });

  it("use the Spanish names of the books", async () => {
    const days = await daysOf("es");
    const day = (where: string) => days.find((d) => d.where === where);
    expect(day("mcheyne 1")).toMatchObject({
      shown: "Génesis 1, Mateo 1, Esdras 1, Hechos 1",
      labels: ["Génesis 1", "Mateo 1", "Esdras 1", "Hechos 1"],
    });
    expect(day("psalms-in-30-days 1")).toMatchObject({
      shown: "Salmos 1-7",
      labels: [1, 2, 3, 4, 5, 6, 7].map((psalm) => `Salmo ${psalm}`),
    });
    expect(day("hope 1")?.labels).toEqual(["Romanos 5:1-11"]);
  });

  it("use the Portuguese names of the books", async () => {
    const days = await daysOf("pt");
    const day = (where: string) => days.find((d) => d.where === where);
    expect(day("mcheyne 1")).toMatchObject({
      shown: "Gênesis 1, Mateus 1, Esdras 1, Atos 1",
      labels: ["Gênesis 1", "Mateus 1", "Esdras 1", "Atos 1"],
    });
    expect(day("psalms-in-30-days 1")).toMatchObject({
      shown: "Salmos 1-7",
      labels: [1, 2, 3, 4, 5, 6, 7].map((psalm) => `Salmo ${psalm}`),
    });
    expect(day("hope 1")?.labels).toEqual(["Romanos 5:1-11"]);
  });

  it.each(Object.keys(PLAN_LANGUAGES))(
    "keep every number the English title has, in the same order: %s",
    async (language) => {
      const numbers = (title: string) => title.replace(/[^\d:,-]/g, "");
      for (const day of await daysOf(language))
        expect(numbers(day.shown)).toBe(numbers(day.built));
    },
  );

  it("have 66 different names in every language", () => {
    for (const { books } of Object.values(PLAN_LANGUAGES))
      expect(new Set(books).size).toBe(66);
  });

  it.each([
    [
      "es",
      "Abdías, Habacuc, Sofonías, Hageo, Romanos, Santiago, Apocalipsis",
      "Devocional",
    ],
    [
      "pt",
      "Obadias, Habacuque, Sofonias, Ageu, Romanos, Tiago, Apocalipse",
      "Devocional",
    ],
  ])(
    "have the short prophets and letters in the order of the books: %s",
    (language, names, devotional) => {
      const { books } = PLAN_LANGUAGES[language];
      expect(
        [31, 35, 36, 37, 45, 59, 66].map((id) => books[id - 1]).join(", "),
      ).toBe(names);
      expect(devotionalLabel(language)).toBe(devotional);
    },
  );
});
