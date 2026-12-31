import { afterEach, describe, expect, it } from "bun:test";
import { loadReadingPlanSeed } from "database/data/reading-plans/load";
import {
  loadTranslatedNames,
  publishDevotionals,
  takeBackDevotionals,
} from "database/data/reading-plans/translations/load";
import { FEATURE_FLAGS } from "../feature-flags/feature-flags.registry";
import { pinFlag } from "../feature-flags/feature-flags.test-helpers";
import {
  conn,
  forgetPeople,
  signedIn,
  signedOut,
} from "../moderation/moderation.test-helpers";
import { withoutTextsIn } from "./seed-data.test-helpers";

const es = loadTranslatedNames("es");
const { plans: seeded } = loadReadingPlanSeed();
const pt = loadTranslatedNames("pt");
const LANGUAGES = [
  ["es", es],
  ["pt", pt],
] as const;
const inLanguage = (names: typeof es, slug: string) => {
  const text = names.plans[slug] ?? seeded.find((p) => p.slug === slug);
  return { title: text.title, description: text.description };
};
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
  it.each(LANGUAGES)(
    "lists the same plans on the same shelves, with the names of: %s",
    async (language, names) => {
      const english = (await get("/catalog")).body;
      const translated = (await get(`/catalog?lang=${language}`)).body;
      const slugs = (catalog: typeof english) =>
        catalog.shelves.map((s: any) => [
          s.slug,
          s.plans.map((p: any) => p.slug),
        ]);
      expect(slugs(translated)).toEqual(slugs(english));
      expect(translated.language_code).toBe(language);
      for (const shelf of translated.shelves) {
        expect(shelf.title).toBe(names.shelves.titles[shelf.slug]);
        for (const card of shelf.plans)
          expect(card.title).toBe(inLanguage(names, card.slug).title);
      }
    },
  );

  it.each(LANGUAGES)(
    "shows no English name or day title on any plan's page: %s",
    async (language, names) => {
      const translated = seeded.filter(({ slug }) => names.plans[slug]);
      const english = new Set(
        translated.flatMap((p) => [
          p.title,
          p.description,
          ...p.days.map((d) => d.title),
        ]),
      );
      for (const { slug, days } of translated) {
        const page = await plan(slug, language);
        expect(page).toMatchObject({
          language_code: language,
          ...inLanguage(names, slug),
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
    },
  );

  it.each([
    ["es", es, "Génesis 1, Mateo 1, Esdras 1, Hechos 1"],
    ["pt", pt, "Gênesis 1, Mateus 1, Esdras 1, Atos 1"],
  ] as const)(
    "names a day by its passages, or by the title written for it: %s",
    async (language, names, title) => {
      const mcheyne = await plan("mcheyne", language);
      expect(mcheyne.days[0].title).toBe(title);
      expect(mcheyne.days[0].segments.map((s: any) => s.label)).toEqual([
        "Devocional",
        ...title.split(", "),
      ]);
      expect((await plan("hope", language)).days[1].title).toBe(
        names.plans.hope.days["2"],
      );
    },
  );

  it.each([
    ["es", ["es-MX", "ES", "es_419"]],
    ["pt", ["pt-BR", "pt-PT", "PT", "pt_BR"]],
  ])("reads a regional code as its language: %s", async (language, codes) => {
    const whole = await plan("hope", language);
    expect(whole.language_code).toBe(language);
    for (const code of codes) expect(await plan("hope", code)).toEqual(whole);
  });

  it("answers in English when Portuguese is taken back, and in Spanish as before", async () => {
    const [english, spanish] = [await plan("hope"), await plan("hope", "es")];
    await withoutTextsIn("pt", async () => {
      const [hope, romans] = [
        await plan("hope", "pt"),
        await plan("romans-in-16-days", "pt"),
      ];
      expect(hope).toMatchObject({
        title: english.title,
        description: english.description,
      });
      expect(hope.days.map((d: any) => [d.title, d.devotional])).toEqual(
        english.days.map((d: any) => [d.title, d.devotional]),
      );
      expect(hope.days[0].segments.at(-1).label).toBe("Romanos 5:1-11");
      expect(romans.title).toBe("Romans in 16 Days");
      expect(romans.days[0].title).toBe("Romanos 1");
      expect(await plan("hope", "es")).toEqual(spanish);
    });
    expect((await plan("hope", "pt")).title).toBe(pt.plans.hope.title);
  });

  it("answers in English for a language with no texts", async () => {
    const english = await plan("hope");
    for (const code of [
      "de",
      "de-DE",
      "it",
      "en",
      "en-US-u-hc-h12",
      "ca-ES-valencia",
      "e",
      "__proto__",
    ])
      expect(await plan("hope", code)).toEqual(english);
    expect((await get("/plans/hope?lang=")).body).toEqual(english);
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
    const english = await plan("hope");
    expect(page.days[0].title).toBe(english.days[0].title);
    expect(page.days[1]).toEqual(english.days[1]);
    const catalogs = [
      (await get("/catalog")).body,
      (await get("/catalog?lang=xx")).body,
    ].map((catalog) => ({
      language: catalog.language_code,
      shelves: catalog.shelves.map((s: any) => s.title),
      others: catalog.shelves
        .flatMap((s: any) => s.plans)
        .filter((p: any) => p.slug !== "hope"),
    }));
    expect(catalogs[1]).toEqual({ ...catalogs[0], language: "xx" });
    expect(await found("xope", "xx")).toEqual(["hope"]);
    expect(await found("hope", "xx")).toEqual(["hope"]);
  });
});

describe("a plan added with its English texts only", () => {
  it("lists no devotional a day does not have in English, whatever its translation holds", async () => {
    const plan_id = await planId("hope");
    const day = () =>
      conn()
        .updateTable("reading_plan_days")
        .where("plan_id", "=", plan_id)
        .where("day_number", "=", 2);
    const [, english] = (await plan("hope")).days;
    await devotionalIn("xx", "hope", 2, "# Xevotional");
    await day()
      .set({ devotional_text: null, devotional_credit: null })
      .execute();
    try {
      const [, shown] = (await plan("hope", "xx")).days;
      expect(shown.devotional).toBeNull();
      expect(shown.segments.map((s: any) => s.kind)).not.toContain(
        "devotional",
      );
    } finally {
      await day()
        .set({
          devotional_text: english.devotional.text,
          devotional_credit: english.devotional.credit,
        })
        .execute();
    }
  });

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
    for (const q of ["difícil", "DIFICIL", "Difícil"]) {
      expect(await found(q, "es")).toEqual(["hope"]);
      expect(await found(q)).toEqual([]);
    }
    expect(await found("ano", "es")).toContain("mcheyne");
    expect(await found("ano")).not.toContain("mcheyne");
  });

  it("takes a wildcard as the character it is", async () => {
    for (const q of ["%", "_", "\\", "％"])
      expect(await found(q, "es")).toEqual([]);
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

describe("searching in Portuguese", () => {
  it("ignores accents and capitals, and finds ç by c", async () => {
    for (const q of ["esperança", "ESPERANCA", "esperanca"]) {
      expect(await found(q, "pt")).toContain("hope");
      expect(await found(q)).toEqual([]);
    }
  });

  it("finds a plan by its English words too, under its Portuguese name", async () => {
    expect((await get("/search?q=Romans&lang=pt")).body.plans).toEqual([
      expect.objectContaining({
        slug: "romans-in-16-days",
        title: pt.plans["romans-in-16-days"].title,
      }),
    ]);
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

  it("keep a day complete when its devotional is published in their language, corrected and taken back", async () => {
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
    const complete = async (lang: string) =>
      (
        await reader.call(
          "GET",
          `/reading-plans/me/${id}?today=${today()}&lang=${lang}`,
        )
      ).body.days[0].complete;
    const plan_id = await planId("romans-in-16-days");
    await conn()
      .insertInto("reading_plan_day_texts")
      .values({ plan_id, day_number: 1, language_code: "xx", title: "Xay" })
      .execute();
    await devotionalIn("xx", "hope", 1, "# Xope");
    const publish = (first: string) =>
      publishDevotionals(
        conn(),
        "xx",
        ["romans-in-16-days"],
        [
          {
            slug: "romans-in-16-days",
            credit: "VerseMate",
            days: Object.fromEntries(
              [first, "# Xecond"].map((text, index) => [
                index + 1,
                { text, made_from: "", translator: "" },
              ]),
            ),
          },
        ],
      );
    const shown = async () =>
      (await plan("romans-in-16-days", "xx")).days
        .slice(0, 2)
        .map((day: any) => day.devotional.text);
    const english = await plan("romans-in-16-days");
    await publish("# Xevotional");
    expect(await shown()).toEqual(["# Xevotional", "# Xecond"]);
    expect(await complete("xx")).toBe(true);
    await publish("# Xorrected");
    expect(await shown()).toEqual(["# Xorrected", "# Xecond"]);
    expect(await complete("xx")).toBe(true);
    await takeBackDevotionals(conn(), "xx", ["romans-in-16-days"]);
    expect(await complete("xx")).toBe(true);
    const [first, ...others] = english.days;
    expect((await plan("romans-in-16-days", "xx")).days).toEqual([
      { ...first, title: "Xay" },
      ...others,
    ]);
    expect((await plan("hope", "xx")).days[0].devotional.text).toBe("# Xope");
  });

  it("stay in English for an app that says no language, whatever the account says", async () => {
    const reader = await spanishReader();
    const started = await start(reader, "hope");
    const id = started.body.run.subscription_id;
    await conn()
      .updateTable("user_reading_plans")
      .set({
        start_date: new Date(Date.now() - 86_400_000)
          .toISOString()
          .slice(0, 10),
      })
      .where("subscription_id", "=", id)
      .execute();
    const read = async (path: string) =>
      (await reader.call("GET", `/reading-plans${path}`)).body;
    const run = await read(`/me/${id}?today=${today()}`);
    const mine = await read(`/me?today=${today()}`);
    const moved = await reader.call(
      "POST",
      `/reading-plans/me/${id}/catch-up`,
      { today: today() },
    );
    const hope = loadReadingPlanSeed().plans.find((p) => p.slug === "hope");
    for (const shown of [started.body.run, run, moved.body]) {
      expect(shown.title).toBe("Hope");
      expect(shown.days.map((d: any) => d.title)).toEqual(
        hope?.days.map((d) => d.title),
      );
    }
    expect(run.missed_days[0].title).toBe(hope?.days[0].title);
    expect(mine.active[0].title).toBe("Hope");
    for (const path of ["/catalog", "/plans/hope", "/search?q=hope"])
      expect(await read(path)).toEqual((await get(path)).body);
    expect(await read("/plans/hope")).toMatchObject({
      language_code: "en",
      title: "Hope",
    });
    expect((await read("/search?q=esperanza")).plans).toEqual([]);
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
