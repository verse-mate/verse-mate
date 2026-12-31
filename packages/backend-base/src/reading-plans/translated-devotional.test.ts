import { describe, expect, it } from "bun:test";
import {
  loadDevotionals,
  loadReadingPlanSeed,
} from "database/data/reading-plans/load";
import {
  type TranslatedDevotionals,
  loadQuotedBible,
  loadTranslatedDevotionals,
  madeFrom,
} from "database/data/reading-plans/translations/load";
import { versesOf } from "./keep-quoted-verses";
import { PLAN_LANGUAGES } from "./plan-language";
import { bookIds, verseCounts } from "./seed-data.test-helpers";
import { translatedDevotionalProblems } from "./translated-devotional";
import { devotionalsProblems } from "./translation-check";

const { plans } = loadReadingPlanSeed();
const english = loadDevotionals();

const words = (count: number) => Array(count).fill("palabra").join(" ");
const HOPE = plans.find((plan) => plan.slug === "hope")?.days[0] ?? {
  segments: [],
};
const SOURCE = [
  "# Hope",
  `God proves his love (Romans 5:8). ${words(60)}`,
  `Romans 5 says "Christ died for us" (Romans 5:8). ${words(60)}`,
  `Hope does not disappoint (Romans 5:3-5; Psalm 23:1). ${words(40)}`,
  "> Where does your hope rest?",
].join("\n\n");
const SPANISH = [
  "# Esperanza",
  `Dios demuestra su amor (Romanos 5:8). ${words(60)}`,
  `Romanos 5 dice "Cristo murió por nosotros" (Romanos 5:8). ${words(60)}`,
  `La esperanza no defrauda (Romanos 5:3-5; Salmo 23:1). ${words(40)}`,
  "> ¿Dónde descansa tu esperanza?",
].join("\n\n");
const WORDS_IN_SPANISH = SPANISH.split("\n\n")
  .slice(1, -1)
  .join(" ")
  .split(" ").length;
const QUOTED = {
  "45:5:8":
    "Pero Dios muestra su amor por nosotros en esto: cuando todavía éramos pecadores, Cristo murió por nosotros.",
};

const problemsOf = async (text: string) =>
  translatedDevotionalProblems({
    language: "es",
    text,
    english: SOURCE,
    day: HOPE,
    englishBooks: await bookIds(),
    verseCounts: await verseCounts(),
    quotedVerses: QUOTED,
  });

describe("the devotionals in other languages", () => {
  it.each(Object.keys(PLAN_LANGUAGES))(
    "are whole plans, reviewed, made from today's English, and pass the check: %s",
    async (language) => {
      const files = loadTranslatedDevotionals(language);
      if (files.length === 0) return;
      const quotedVerses = loadQuotedBible(language).verses;
      const [englishBooks, lastVerses] = [await bookIds(), await verseCounts()];
      const problems = devotionalsProblems(english, files);
      for (const { slug, days } of files)
        for (const [number, { text }] of Object.entries(days)) {
          const day = plans
            .find((plan) => plan.slug === slug)
            ?.days.find((d) => String(d.day_number) === number);
          const source = english.find((file) => file.slug === slug);
          if (!day || !source) continue;
          problems.push(
            ...translatedDevotionalProblems({
              language,
              text,
              english: source.days[number].text,
              day,
              englishBooks,
              verseCounts: lastVerses,
              quotedVerses,
            }).map((problem) => `${slug} day ${number}: ${problem}`),
          );
        }
      expect(problems).toEqual([]);
    },
  );
});

describe("the check of a Spanish devotional", () => {
  it("accepts one that cites what the English cites", async () => {
    expect(await problemsOf(SPANISH)).toEqual([]);
  });

  it("accepts a quote that opens with its own capital", async () => {
    expect(
      await problemsOf(
        SPANISH.replace(
          '"Cristo murió por nosotros"',
          '"Cuando todavía éramos pecadores"',
        ),
      ),
    ).toEqual([]);
  });

  it("accepts a quote that asks, and one of two questions", async () => {
    const asked =
      "¿Por qué estás abatida, alma mía? ¿Por qué te angustias dentro de mí?";
    for (const line of [
      '"¿Por qué estás abatida, alma mía?" pregunta el salmo (Salmo 23:1).',
      '"¿Por qué estás abatida, alma mía? ¿Por qué te angustias" dice (Salmo 23:1).',
    ])
      expect(
        translatedDevotionalProblems({
          language: "es",
          text: SPANISH.replace(
            "La esperanza no defrauda (Romanos 5:3-5; Salmo 23:1).",
            `Dios habla hoy (Romanos 5:3-5). ${line}`,
          ),
          english: SOURCE,
          day: HOPE,
          englishBooks: await bookIds(),
          verseCounts: await verseCounts(),
          quotedVerses: { ...QUOTED, "19:23:1": asked },
        }),
      ).toEqual([]);
  });

  it("accepts a quote from a later verse of the passage it cites", async () => {
    expect(
      translatedDevotionalProblems({
        language: "es",
        text: SPANISH.replace(
          "La esperanza no defrauda",
          'Pablo dice que "la esperanza no nos avergüenza"',
        ),
        english: SOURCE,
        day: HOPE,
        englishBooks: await bookIds(),
        verseCounts: await verseCounts(),
        quotedVerses: {
          ...QUOTED,
          "45:5:5": "Y la esperanza no nos avergüenza, porque el amor de Dios",
        },
      }),
    ).toEqual([]);
  });

  it("accepts a book whose name opens with an accent, named in the sentence", async () => {
    expect(
      translatedDevotionalProblems({
        language: "es",
        text: SPANISH.replace("La esperanza no", "Éxodo 3 lo dice. No"),
        english: SOURCE.replace(
          "Hope does not",
          "Exodus 3 says so. It does not",
        ),
        day: HOPE,
        englishBooks: await bookIds(),
        verseCounts: await verseCounts(),
        quotedVerses: QUOTED,
      }),
    ).toEqual([]);
  });

  it.each<[string, (text: string) => string, string[]]>([
    [
      "a passage dropped",
      (text) => text.replace("; Salmo 23:1", ""),
      ["does not cite Psalm 23:1, which the English cites"],
    ],
    [
      "a passage added",
      (text) => text.replace("Salmo 23:1", "Salmo 23:1; Juan 3:16"),
      ["cites Juan 3:16, which the English does not cite"],
    ],
    [
      "a passage changed",
      (text) => text.replace("5:3-5", "5:3-4"),
      [
        "does not cite Romans 5:3-5, which the English cites",
        "cites Romanos 5:3-4, which the English does not cite",
      ],
    ],
    [
      "a book by its English name",
      (text) => text.replace("Salmo 23:1", "Psalm 23:1"),
      [
        "cites (Psalm 23:1), not in the form Book C:V or Book C:V-V",
        "does not cite Psalm 23:1, which the English cites",
      ],
    ],
    [
      "a quote one word away from the verse",
      (text) => text.replace("murió por nosotros", "murió por todos"),
      [
        'quotes "Cristo murió por todos", which is not in the verse it cites word for word',
      ],
    ],
    [
      "a quote that cuts a word",
      (text) =>
        text.replace("Cristo murió por nosotros", "Cristo murió por nos"),
      [
        'quotes "Cristo murió por nos", which is not in the verse it cites word for word',
      ],
    ],
    ...[149, 301].map((total): [string, (text: string) => string, string[]] => [
      `${total} words`,
      (text) =>
        text.replace(
          ` ${words(40)}\n`,
          ` ${words(40 + total - WORDS_IN_SPANISH)}\n`,
        ),
      [`has ${total} words, not 150 to 300`],
    ]),
    [
      "another number of paragraphs",
      (text) => text.replace("palabra palabra", "palabra\n\npalabra"),
      ["has 4 paragraphs where the English has 3"],
    ],
    [
      "a question with no opening mark",
      (text) => text.replace("¿Dónde", "Dónde"),
      ["Meditation does not open with ¿"],
    ],
    [
      "a Bible version named",
      (text) =>
        text.replace(
          "Dios demuestra",
          "La Reina-Valera dice que Dios demuestra",
        ),
      ["names a Bible version (Reina-Valera)"],
    ],
    ...[
      "RVR1960",
      "RVR1977",
      "RVA2015",
      "RV60",
      "NVI",
      "reina-valera",
      "Nueva versión internacional",
      "Biblia en español sencillo",
      "Dios Habla Hoy",
      "Biblia de Jerusalén",
    ].map((version): [string, (text: string) => string, string[]] => [
      `${version} named`,
      (text) =>
        text.replace("Dios demuestra", `La ${version} dice que demuestra`),
      [`names a Bible version (${version})`],
    ]),
    [
      "a second verse with no book",
      (text) =>
        text.replace("Romanos 5 dice", "Romanos 5, y también 8:28, dice"),
      ["has 8:28 without the name of its book"],
    ],
    [
      "a verse under a short book name",
      (text) => text.replace("palabra palabra", "palabra Apoc. 3:20 palabra"),
      ["has 3:20 without the name of its book"],
    ],
    [
      "a verse named in words",
      (text) =>
        text.replace("palabra palabra", "palabra Mateo, capítulo 6, palabra"),
      ["cites capítulo 6, which the English does not cite"],
    ],
    [
      "a second chapter the English does not name",
      (text) => text.replace("Romanos 5 dice", "Romanos 5 y 6 dice"),
      ["cites Romanos 5 y 6, which the English does not cite"],
    ],
    [
      "a passage moved to another paragraph",
      (text) =>
        text
          .replace("; Salmo 23:1", "")
          .replace("(Romanos 5:8)", "(Romanos 5:8; Salmo 23:1)"),
      [
        "cites Salmo 23:1, which the English does not cite",
        "does not cite Psalm 23:1, which the English cites",
      ],
    ],
    [
      "an empty quote",
      (text) => text.replace("Cristo murió por nosotros", "..."),
      ['quotes "...", which is not in the verse it cites word for word'],
    ],
    [
      "a quote whose verse was not kept",
      (text) =>
        text.replace("La esperanza no defrauda", 'Dice "no nos avergüenza"'),
      ['quotes "no nos avergüenza" from a verse that is not kept'],
    ],
    [
      "a phrase in a sentence that cites nothing",
      (text) =>
        text.replace(
          "palabra palabra",
          'palabra. Dice "por nosotros" siempre. Y palabra',
        ),
      ['quotes "por nosotros" in a sentence that cites no reference'],
    ],
    ...["os", "vos", "Ud."].map(
      (word): [string, (text: string) => string, string[]] => [
        `the address "${word}"`,
        (text) => text.replace("palabra palabra", `palabra ${word} palabra`),
        [`uses "${word}"`],
      ],
    ),
    [
      "an address to a group in the form of Spain",
      (text) => text.replace("su amor", "vuestro amor"),
      ['uses "vuestro"'],
    ],
    [
      "a formal address",
      (text) =>
        text.replace("Dios demuestra su", "Dios le demuestra a usted su"),
      ['uses "usted"'],
    ],
    ...["«amor»", "“amor”", "‘amor’", "'amor'", "´amor´"].map(
      (quoted): [string, (text: string) => string, string[]] => [
        `the marks of ${quoted}`,
        (text) => text.replace("su amor", `su ${quoted}`),
        ["contains a quotation mark other than double quotation marks"],
      ],
    ),
  ])("refuses %s", async (_, edit, expected) => {
    const found = await problemsOf(edit(SPANISH));
    for (const problem of expected)
      expect(found.some((line) => line.startsWith(problem))).toBe(true);
    expect(found).toHaveLength(expected.length);
  });
});

const PORTUGUESE = [
  "# Esperança",
  `Deus demonstra o seu amor (Romanos 5:8). ${words(60)}`,
  `Romanos 5 diz "Cristo morreu por nós" (Romanos 5:8). ${words(60)}`,
  `A esperança que você tem não decepciona (Romanos 5:3-5; Salmo 23:1). ${words(40)}`,
  "> Onde descansa a sua esperança?",
].join("\n\n");
const WORDS_IN_PORTUGUESE = PORTUGUESE.split("\n\n")
  .slice(1, -1)
  .join(" ")
  .split(" ").length;

const problemsInPortuguese = async (text: string, english = SOURCE) =>
  translatedDevotionalProblems({
    language: "pt",
    text,
    english,
    day: HOPE,
    englishBooks: await bookIds(),
    verseCounts: await verseCounts(),
    quotedVerses: {
      "45:5:8":
        "Mas Deus demonstra o seu próprio amor para conosco: enquanto ainda éramos pecadores, Cristo morreu por nós.",
      "19:23:1": "Não temerei mal algum, pois tu estás comigo, d’água.",
    },
  });

describe("the check of a Portuguese devotional", () => {
  const verse = (phrase: string) =>
    PORTUGUESE.replace(
      "A esperança que você tem não decepciona (Romanos 5:3-5; Salmo 23:1).",
      `Você espera (Romanos 5:3-5). O salmo diz "${phrase}" (Salmo 23:1).`,
    );

  it.each([
    ["one that cites what the English cites", PORTUGUESE],
    ["the Bible's own form of address in a quote", verse("tu estás comigo")],
    ["an apostrophe in a quote", verse("d'água")],
    ["a straight apostrophe", PORTUGUESE.replace("palabra", "copo d'água")],
    [
      "a curly apostrophe",
      PORTUGUESE.replace("Deus demonstra", "Um copo d’água demonstra"),
    ],
    [
      "an apostrophe in a name",
      PORTUGUESE.replace("Deus demonstra", "Robert M'Cheyne demonstra"),
    ],
  ])("accepts %s", async (_, text) => {
    expect(await problemsInPortuguese(text)).toEqual([]);
  });

  it.each<[string, (text: string) => string, string[]]>([
    [
      "a quote one word away from the verse",
      (text) => text.replace("morreu por nós", "morreu por todos"),
      [
        'quotes "Cristo morreu por todos", which is not in the verse it cites word for word',
      ],
    ],
    ...[149, 301].map((total): [string, (text: string) => string, string[]] => [
      `${total} words`,
      (text) =>
        text.replace(
          ` ${words(40)}\n`,
          ` ${words(40 + total - WORDS_IN_PORTUGUESE)}\n`,
        ),
      [`has ${total} words, not 150 to 300`],
    ]),
    [
      "another number of paragraphs",
      (text) => text.replace("palabra palabra", "palabra\n\npalabra"),
      ["has 4 paragraphs where the English has 3"],
    ],
    [
      "a sentence left over in the Bible file",
      (text) => text.replace("palabra", "Aqui está a tradução do texto"),
      [
        'has "Aqui está a tradução", which is left over in the Bible file and is not Scripture',
      ],
    ],
    [
      "no closing question",
      (text) => text.replace("esperança?", "esperança."),
      ["Meditation is not one question ending in ?"],
    ],
    [
      "a passage added",
      (text) => text.replace("Salmo 23:1", "Salmo 23:1; João 3:16"),
      ["cites João 3:16, which the English does not cite"],
    ],
    [
      "a second chapter the English does not name",
      (text) => text.replace("Romanos 5 diz", "Romanos 5 e 6 diz"),
      ["cites Romanos 5 e 6, which the English does not cite"],
    ],
    [
      "a verse named in words",
      (text) =>
        text.replace("palabra palabra", "palabra Mateus, capítulo 6, palabra"),
      ["cites capítulo 6, which the English does not cite"],
    ],
    ...[
      "Almeida",
      "Nova Almeida Atualizada",
      "ARA",
      "NVI",
      "NVT",
      "NTLH",
      "Nova Versão Internacional",
      "Nova versão transformadora",
      "Bíblia Livre",
      "Bíblia Portuguesa Mundial",
      "Bíblia de Jerusalém",
      "King James",
    ].map((version): [string, (text: string) => string, string[]] => [
      `${version} named`,
      (text) =>
        text.replace("Deus demonstra", `A ${version} diz que demonstra`),
      ["names a Bible version ("],
    ]),
    ...["tu", "Teu", "te", "ti", "contigo", "vós", "vosso", "convosco"].map(
      (word): [string, (text: string) => string, string[]] => [
        `the address "${word}"`,
        (text) => text.replace("palabra palabra", `palabra ${word} palabra`),
        [`uses "${word}"`],
      ],
    ),
    ...["«amor»", "“amor”", "‘amor’", "'amor'", "’amor’", "´amor´"].map(
      (quoted): [string, (text: string) => string, string[]] => [
        `the marks of ${quoted}`,
        (text) => text.replace("seu amor", `seu ${quoted}`),
        ["contains a quotation mark other than double quotation marks"],
      ],
    ),
  ])("refuses %s", async (_, edit, expected) => {
    const found = await problemsInPortuguese(edit(PORTUGUESE));
    for (const problem of expected)
      expect(found.some((line) => line.startsWith(problem))).toBe(true);
    expect(found).toHaveLength(expected.length);
  });

  it("does not take the name Judas for the letter", async () => {
    expect(
      await problemsInPortuguese(
        PORTUGUESE.replace(
          "Deus demonstra",
          "Judas tinha 30 moedas. Demonstra",
        ),
      ),
    ).toEqual([]);
  });
});

describe("the release check of a plan's devotionals", () => {
  const hope = english.find((file) => file.slug === "hope");
  const whole = (): TranslatedDevotionals => ({
    slug: "hope",
    credit: "VerseMate",
    days: Object.fromEntries(
      Object.entries(hope?.days ?? {}).map(([day, { text }]) => [
        day,
        {
          text: SPANISH,
          made_from: madeFrom([text]),
          translator: "translator-1",
          reviewer: "reviewer-1",
          review: "ok",
        },
      ]),
    ),
  });

  it("accepts a whole plan, reviewed by another session", () => {
    expect(devotionalsProblems(english, [whole()])).toEqual([]);
  });

  it.each<[string, (file: TranslatedDevotionals) => void, string]>([
    [
      "a plan with a day missing",
      ({ days }) => Reflect.deleteProperty(days, "3"),
      "hope day 3: is not translated",
    ],
    [
      "a day the plan does not have",
      ({ days }) => {
        days["8"] = days["7"];
      },
      "hope day 8: the plan has no such day",
    ],
    [
      "an English text corrected since",
      ({ days }) => {
        days["2"].made_from = "0000000000000000";
      },
      "hope day 2: the English changed since: correct it, or confirm it still says the same",
    ],
    [
      "a day its translator reviewed",
      ({ days }) => {
        days["2"].reviewer = "translator-1";
      },
      "hope day 2: was reviewed by its own translator",
    ],
    [
      "a flagged day",
      ({ days }) => {
        days["2"].review = "flagged";
      },
      "hope day 2: review is not ok",
    ],
    [
      "another credit",
      (file) => {
        file.credit = "Traducido";
      },
      "hope: the credit is not VerseMate",
    ],
  ])("refuses %s", (_, edit, problem) => {
    const file = whole();
    edit(file);
    expect(devotionalsProblems(english, [file])).toEqual([problem]);
  });
});

describe("the verses of a Bible file", () => {
  it("are found by their book, whatever else the file holds before it", () => {
    const verses = versesOf(
      "MAL 4:6 Ele\nTOB 1:1 O livro\nDNG 1:1 No terceiro\nMAT 1:1 O livro\nROM 5:8 Mas Deus\n",
    );
    expect([...verses]).toEqual([
      ["39:4:6", "Ele"],
      ["40:1:1", "O livro"],
      ["45:5:8", "Mas Deus"],
    ]);
  });

  it("are kept without what a translator left in the file", () => {
    expect([
      ...versesOf(
        "JER 1:19 “para livrá-lo.” Aqui está a tradução do capítulo 2 nas diretrizes USFM exigidas:\nPSA 89:52 Amém e Amém. ```\nPSA 98:9 com equidade. ```usfm\n",
      ),
    ]).toEqual([
      ["24:1:19", "“para livrá-lo.”"],
      ["19:89:52", "Amém e Amém."],
      ["19:98:9", "com equidade."],
    ]);
  });

  it("are numbered by the order of their books", () => {
    expect([
      ...versesOf(
        "\uFEFFGEN 1:1 Al principio\r\nGEN 1:2 La tierra\r\nEXO 1:1 Estos\r\n",
      ),
    ]).toEqual([
      ["1:1:1", "Al principio"],
      ["1:1:2", "La tierra"],
      ["2:1:1", "Estos"],
    ]);
  });
});
