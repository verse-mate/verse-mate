import { afterEach, describe, expect, it } from "bun:test";
import { loadReadingPlanSeed } from "database/data/reading-plans/load";
import { loadTranslatedNames } from "database/data/reading-plans/translations/load";
import { FEATURE_FLAGS } from "../feature-flags/feature-flags.registry";
import { pinFlag } from "../feature-flags/feature-flags.test-helpers";
import {
  conn,
  forgetPeople,
  signedIn,
  signedOut,
} from "../moderation/moderation.test-helpers";

const es = loadTranslatedNames("es");
const today = () => new Date().toISOString().slice(0, 10);
const get = (path: string) => signedOut("GET", `/reading-plans${path}`);
const plan = async (slug: string, lang?: string) =>
  (await get(`/plans/${slug}${lang ? `?lang=${lang}` : ""}`)).body;
const found = async (q: string, lang?: string) =>
  (
    await get(
      `/search?q=${encodeURIComponent(q)}${lang ? `&lang=${lang}` : ""}`,
    )
  ).body.plans.map((p: { slug: string }) => p.slug);

const planId = async (slug: string) =>
  (
    await conn()
      .selectFrom("reading_plans")
      .select("plan_id")
      .where("slug", "=", slug)
      .executeTakeFirstOrThrow()
  ).plan_id;

const devotionalIn = async (
  language_code: string,
  slug: string,
  day_number: number,
  devotional_text: string | null,
) =>
  conn()
    .insertInto("reading_plan_day_texts")
    .values({
      plan_id: await planId(slug),
      day_number,
      language_code,
      devotional_text,
    })
    .onConflict((oc) =>
      oc
        .columns(["plan_id", "day_number", "language_code"])
        .doUpdateSet({ devotional_text }),
    )
    .execute();

const spanishReader = async () => {
  const reader = await signedIn({ firstName: "Eva", lastName: "Lima" });
  await pinFlag(conn(), FEATURE_FLAGS.READING_PLANS, reader.id);
  await conn()
    .updateTable("user")
    .set({ preferred_language: "es" })
    .where("id", "=", reader.id)
    .execute();
  return reader;
};

afterEach(async () => {
  await conn()
    .deleteFrom("reading_plan_texts")
    .where("language_code", "=", "xx")
    .execute();
  await conn()
    .deleteFrom("reading_plan_day_texts")
    .where("language_code", "=", "xx")
    .execute();
  await forgetPeople();
});

describe("plans in the reader's language", () => {
  it("lists the same plans on the same shelves, with Spanish names", async () => {
    const english = (await get("/catalog")).body;
    const spanish = (await get("/catalog?lang=es")).body;
    const slugs = (catalog: typeof english) =>
      catalog.shelves.map((s: any) => [
        s.slug,
        s.plans.map((p: any) => p.slug),
      ]);
    expect(slugs(spanish)).toEqual(slugs(english));
    expect(spanish.language_code).toBe("es");
    for (const shelf of spanish.shelves) {
      expect(shelf.title).toBe(es.shelves.titles[shelf.slug]);
      for (const card of shelf.plans)
        expect(card.title).toBe(es.plans[card.slug].title);
    }
  });

  it("shows no English name or day title on any plan's page", async () => {
    const english = new Set(
      loadReadingPlanSeed().plans.flatMap((p) => [
        p.title,
        p.description,
        ...p.days.map((d) => d.title),
      ]),
    );
    for (const { slug, days } of loadReadingPlanSeed().plans) {
      const page = await plan(slug, "es");
      expect(page).toMatchObject({
        language_code: "es",
        title: es.plans[slug].title,
        description: es.plans[slug].description,
      });
      expect(page.days).toHaveLength(days.length);
      const left = page.days
        .map((d: { title: string }) => d.title)
        .filter(
          (title: string) =>
            english.has(title) &&
            !/^((Job|Joel|Daniel|[12] Samuel) [\d-]+(, )?)+$/.test(title),
        );
      expect({ slug, left }).toEqual({ slug, left: [] });
    }
  });

  it("names a day by its passages, or by the title written for it", async () => {
    const mcheyne = await plan("mcheyne", "es");
    expect(mcheyne.days[0].title).toBe(
      "Génesis 1, Mateo 1, Esdras 1, Hechos 1",
    );
    expect(mcheyne.days[0].segments.map((s: any) => s.label)).toEqual([
      "Devocional",
      "Génesis 1",
      "Mateo 1",
      "Esdras 1",
      "Hechos 1",
    ]);
    expect((await plan("hope", "es")).days[1].title).toBe(
      es.plans.hope.days["2"],
    );
  });

  it("shows a devotional in English until it exists in the language", async () => {
    const [english, spanish] = [
      await plan("romans-in-16-days"),
      await plan("romans-in-16-days", "es"),
    ];
    expect(spanish.days[0].devotional).toEqual(english.days[0].devotional);
  });

  it("reads a regional code as its language", async () => {
    const spanish = await plan("hope", "es");
    for (const code of ["es-MX", "ES", "es_419"])
      expect(await plan("hope", code)).toEqual(spanish);
  });

  it("answers in English for a language with no texts", async () => {
    const english = await plan("hope");
    for (const code of ["de", "de-DE", "en", "en-US", "zz"])
      expect(await plan("hope", code)).toEqual(english);
    expect((await get("/catalog?lang=de")).body).toEqual(
      (await get("/catalog")).body,
    );
  });

  it("serves a third language from its texts alone", async () => {
    await conn()
      .insertInto("reading_plan_texts")
      .values({
        plan_id: await planId("hope"),
        language_code: "xx",
        title: "Xope",
        description: "Xeven days",
      })
      .execute();
    await devotionalIn("xx", "hope", 1, "# Xevotional");
    const page = await plan("hope", "xx");
    expect(page).toMatchObject({ language_code: "xx", title: "Xope" });
    expect(page.days[0].devotional).toEqual({
      text: "# Xevotional",
      credit: "VerseMate",
    });
    expect(page.days[1].devotional).toEqual(
      (await plan("hope")).days[1].devotional,
    );
  });
});

describe("a plan added with its English texts only", () => {
  it("has Spanish labels and passage titles, and its own words in English", async () => {
    const { plan_id } = await conn()
      .insertInto("reading_plans")
      .values({
        slug: "added-later",
        title: "Added later",
        description: "Only in English",
        duration_days: 2,
        cover_style: "ink",
        publisher_name: "VerseMate",
      })
      .returning("plan_id")
      .executeTakeFirstOrThrow();
    try {
      await conn()
        .insertInto("reading_plan_days")
        .values([
          { plan_id, day_number: 1, title: "John 1" },
          { plan_id, day_number: 2, title: "A written title" },
        ])
        .execute();
      await conn()
        .insertInto("reading_plan_segments")
        .values(
          [1, 2].map((day_number) => ({
            plan_id,
            day_number,
            position: 1,
            book_id: 43,
            chapter_start: day_number,
            chapter_end: day_number,
          })),
        )
        .execute();
      const page = await plan("added-later", "es");
      expect(page).toMatchObject({
        language_code: "en",
        title: "Added later",
        description: "Only in English",
      });
      expect(page.days.map((d: any) => [d.title, d.segments[0].label])).toEqual(
        [
          ["Juan 1", "Juan 1"],
          ["A written title", "Juan 2"],
        ],
      );
    } finally {
      await conn()
        .deleteFrom("reading_plans")
        .where("plan_id", "=", plan_id)
        .execute();
    }
  });
});

describe("searching in Spanish", () => {
  it("ignores accents and capitals, and finds ñ by n", async () => {
    for (const q of ["génesis", "GENESIS", "Génesis"])
      expect(await found(q, "es")).toContain("bible-in-a-year");
    expect(await found("ano", "es")).toContain("bible-in-a-year");
  });

  it("finds a plan by its English words too, under its Spanish name", async () => {
    expect((await get("/search?q=Romans&lang=es")).body.plans).toEqual([
      expect.objectContaining({
        slug: "romans-in-16-days",
        title: es.plans["romans-in-16-days"].title,
      }),
    ]);
  });

  it("finds nothing for a word in no name or description", async () => {
    expect(await found("xilófono", "es")).toEqual([]);
  });

  it("does not look in Spanish for an app that says no language", async () => {
    expect(await found("Romanos")).toEqual([]);
    expect(await found("Romans")).toEqual(["romans-in-16-days"]);
  });
});

describe("a reader's own plans across languages", () => {
  const start = (
    reader: Awaited<ReturnType<typeof spanishReader>>,
    slug: string,
    lang = "",
  ) =>
    reader.call("POST", `/reading-plans/me${lang}`, { slug, today: today() });

  it("keep their ticks, dates and streak, and change only their words", async () => {
    const reader = await spanishReader();
    const started = await start(reader, "hope", "?lang=es");
    expect(started.body.run.title).toBe("Esperanza");
    const id = started.body.run.subscription_id;
    for (const position of [0, 1])
      await reader.call("PUT", `/reading-plans/me/${id}/progress`, {
        day_number: 1,
        position,
        completed: true,
        today: today(),
      });
    const read = async (path: string, lang: string) =>
      (
        await reader.call(
          "GET",
          `/reading-plans/me${path}?today=${today()}${lang}`,
        )
      ).body;
    const [english, spanish] = [
      await read(`/${id}`, ""),
      await read(`/${id}`, "&lang=es"),
    ];
    const wordless = (run: any) => ({
      ...run,
      title: "",
      days: run.days.map((d: any) => ({ ...d, title: "" })),
    });
    expect(wordless(spanish)).toEqual(wordless(english));
    expect(english).toMatchObject({ title: "Hope", completed_days: 1 });
    expect(spanish.days.map((d: any) => d.title)).toEqual(
      Object.values(es.plans.hope.days),
    );
    const [mine, mias] = [await read("", ""), await read("", "&lang=es")];
    expect(mias.active[0]).toEqual({ ...mine.active[0], title: "Esperanza" });
    expect(mias.streak).toEqual(mine.streak);
  });

  it("are one plan: it cannot be started again in the other language", async () => {
    const reader = await spanishReader();
    const first = await start(reader, "hope");
    const second = await start(reader, "hope", "?lang=es");
    expect(second).toMatchObject({
      status: 409,
      body: {
        details: { subscription_id: first.body.run.subscription_id },
      },
    });
  });

  it("keep a day complete when its devotional appears in Spanish and when it is taken back", async () => {
    const reader = await spanishReader();
    const id = (await start(reader, "romans-in-16-days")).body.run
      .subscription_id;
    for (const position of [0, 1])
      await reader.call("PUT", `/reading-plans/me/${id}/progress`, {
        day_number: 1,
        position,
        completed: true,
        today: today(),
      });
    const complete = async () =>
      (await reader.call("GET", `/reading-plans/me/${id}?today=${today()}`))
        .body.days[0].complete;
    const plan_id = await planId("romans-in-16-days");
    const before = await plan("romans-in-16-days", "es");
    await devotionalIn("es", "romans-in-16-days", 1, "# Prueba");
    try {
      expect(await complete()).toBe(true);
      expect(
        (await plan("romans-in-16-days", "es")).days[0].devotional.text,
      ).toBe("# Prueba");
    } finally {
      if (
        before.days[0].devotional.text ===
        (await plan("romans-in-16-days")).days[0].devotional.text
      )
        await conn()
          .deleteFrom("reading_plan_day_texts")
          .where("plan_id", "=", plan_id)
          .where("day_number", "=", 1)
          .where("language_code", "=", "es")
          .execute();
      else
        await devotionalIn(
          "es",
          "romans-in-16-days",
          1,
          before.days[0].devotional.text,
        );
    }
    expect(await complete()).toBe(true);
    expect(await plan("romans-in-16-days", "es")).toEqual(before);
  });

  it("stay in English for an app that says no language, whatever the account says", async () => {
    const reader = await spanishReader();
    const id = (await start(reader, "hope")).body.run.subscription_id;
    const run = (
      await reader.call("GET", `/reading-plans/me/${id}?today=${today()}`)
    ).body;
    const page = (await reader.call("GET", "/reading-plans/plans/hope")).body;
    const hope = loadReadingPlanSeed().plans.find((p) => p.slug === "hope");
    expect(run.title).toBe("Hope");
    expect(run.days.map((d: any) => d.title)).toEqual(
      hope?.days.map((d) => d.title),
    );
    expect(page.language_code).toBe("en");
    expect(page.days[0].segments[0].label).toBe("Devotional");
  });

  it("name the missed days in the language asked for, after Catch Me Up too", async () => {
    const reader = await spanishReader();
    const id = (await start(reader, "acts-in-28-days")).body.run
      .subscription_id;
    await conn()
      .updateTable("user_reading_plans")
      .set({
        start_date: new Date(Date.now() - 3 * 86_400_000)
          .toISOString()
          .slice(0, 10),
      })
      .where("subscription_id", "=", id)
      .execute();
    const run = (
      await reader.call(
        "GET",
        `/reading-plans/me/${id}?today=${today()}&lang=es`,
      )
    ).body;
    expect(run.missed_days.map((d: any) => d.title)).toEqual([
      "Hechos 1",
      "Hechos 2",
      "Hechos 3",
    ]);
    const moved = await reader.call(
      "POST",
      `/reading-plans/me/${id}/catch-up?lang=es`,
      { today: today() },
    );
    expect(moved.body).toMatchObject({ title: "Hechos en 28 días" });
    expect(moved.body.days[0].title).toBe("Hechos 1");
  });
});
