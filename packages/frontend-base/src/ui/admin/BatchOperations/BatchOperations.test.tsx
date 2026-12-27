import { describe, expect, it } from "bun:test";
import {
  apiAnswers,
  cleanup,
  expectFocus,
  expectNone,
  screen,
  userEvent,
  waitFor,
  within,
} from "../../../test/dom";
import { openSection } from "../frame/section.test-helpers";

const { BatchOperations } = await import("./BatchOperations");

const batch = (id: number, batch_type: string, more: object = {}) => ({
  id,
  batch_type,
  openai_batch_id: `batch_${id}`,
  status: "completed",
  created_at: "2025-06-03T12:00:00.000Z",
  actual_cost: 0.5,
  book_name: null,
  bible_version: "NASB1995",
  target_language_code: null,
  topic_category: null,
  topic_id: null,
  error_file_content: null,
  ...more,
});

const LANGUAGES = [
  { language_code: "es", name: "Spanish", native_name: "Español" },
  { language_code: "en-US", name: "English", native_name: "English" },
];

const running = {
  id: "batch_7",
  status: "in_progress",
  progress: 0.5,
  total: 4,
  completed: 2,
  failed: 1,
};

const notCounted = {
  id: "batch_7",
  status: "validating",
  progress: 0,
  total: 0,
  completed: 0,
  failed: 0,
};

type Answer = object | null | undefined;

function aBackend() {
  const reads: Record<string, Answer> = {
    "/admin/batch-history": [],
    "/bible/languages": LANGUAGES,
    "/topics/search": { topics: [{ topic_id: "t1", name: "The Flood" }] },
  };
  const backend = {
    reads,
    asked: [] as string[],
    sent: [] as [string, any][],
    answers: {} as Record<string, Answer>,
    status: 200,
    hold: Promise.resolve(),
  };
  apiAnswers(async (path, init) => {
    const { method = "GET", body } = init ?? {};
    const { pathname, search } = new URL(path, "http://localhost");
    if (method === "GET") {
      backend.asked.push(pathname + search);
      if (!(pathname in backend.reads)) return undefined;
      const answer = backend.reads[pathname];
      return answer
        ? Response.json(answer)
        : Response.json({}, { status: 500 });
    }
    const route = `${method} ${pathname.replace("/admin/", "")}`;
    backend.sent.push([route, body ? JSON.parse(String(body)) : undefined]);
    await backend.hold;
    if (backend.status !== 200)
      return Response.json({}, { status: backend.status });
    const answer = route in backend.answers ? backend.answers[route] : {};
    return answer === undefined ? new Response("") : Response.json(answer);
  });
  return backend;
}

const held = (backend: ReturnType<typeof aBackend>) => {
  let answered = () => {};
  backend.hold = new Promise((resolve) => {
    answered = resolve;
  });
  return () => answered();
};

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) => userEvent.click(button(name));
const tick = (name: string) =>
  userEvent.click(screen.getByRole("checkbox", { name }));
const isOff = (name: string) =>
  button(name).getAttribute("aria-disabled") === "true";
const choose = (label: string, option: string) =>
  userEvent.selectOptions(field(label), option);
const rewrite = async (label: string, text: string) => {
  await userEvent.clear(field(label));
  if (text) await userEvent.type(field(label), text);
};

const dialog = () => within(screen.getByRole("dialog"));
const answer = (name: string) =>
  userEvent.click(dialog().getByRole("button", { name }));

const told = async (role: "alert" | "status", words: RegExp | string) => {
  await waitFor(() =>
    expect(
      screen
        .queryAllByRole(role)
        .map((region) => region.textContent)
        .filter(Boolean)
        .join("\n"),
    ).toMatch(words),
  );
};

const open = async () => {
  openSection("/admin/batches", <BatchOperations />);
  await screen.findByLabelText("Book");
};

const rowOf = async (id: number) => {
  const cell = await screen.findByRole("cell", { name: String(id) });
  return within(cell.closest("tr") as HTMLElement);
};

const cells = async (id: number) =>
  (await rowOf(id)).getAllByRole("cell").map((cell) => cell.textContent);

const SETTINGS = { model: "gpt-6.1-sol", effort: "medium" };
const ALL_TYPES = ["summary", "detailed", "byline"];

describe("Batches: starting one", () => {
  it("asks before the whole Bible is written, says what it takes, and reads the list again", async () => {
    const backend = aBackend();
    await open();
    await screen.findByText("No batches yet.");

    await press("Create New Batch");
    expect(backend.sent).toEqual([]);
    dialog().getByRole("heading", {
      name: "Create a batch for the whole Bible?",
    });
    dialog().getByText("Written again");
    dialog().getByText(/translations that exist for what it wrote/);
    backend.reads["/admin/batch-history"] = [batch(9, "bible")];
    await answer("Create Batch");

    await told("status", "The batch for the whole Bible was created.");
    expect(backend.sent).toEqual([
      [
        "POST batch-explanations",
        {
          type: "bible",
          ...SETTINGS,
          bibleVersion: "NASB1995",
          explanationTypes: ALL_TYPES,
          skipExisting: false,
          maxOutputTokens: 50000,
        },
      ],
    ]);
    await rowOf(9);
  });

  it("writes only the chosen chapters of a book, with the chosen settings", async () => {
    const backend = aBackend();
    await open();
    await choose("Book", "Genesis (OT)");
    await press("All of Genesis");
    for (const chapter of ["10", "3", "1", "2"]) await tick(chapter);
    button("1 to 3, 10");
    await choose("Model", "GPT-6 Luna ($0.10/$0.50 per 1M tokens)");
    await choose("Effort Level", "High: slower, more reasoning");
    await rewrite("Max Tokens", "9000");
    await tick("Byline");
    await tick("Don’t replace existing explanations");

    await press("Create New Batch");
    dialog().getByText("Kept, and not written again");
    await answer("Create Batch");

    await told("status", "The batch for Genesis 1 to 3, 10 was created.");
    expect(backend.sent[0][1]).toEqual({
      type: "book",
      bookName: "Genesis",
      chapters: [1, 2, 3, 10],
      model: "gpt-6-luna",
      effort: "high",
      bibleVersion: "NASB1995",
      explanationTypes: ["summary", "detailed"],
      skipExisting: true,
      maxOutputTokens: 9000,
    });
  });

  it("forgets the chapters when the book changes", async () => {
    aBackend();
    await open();
    await choose("Book", "Genesis (OT)");
    await press("All of Genesis");
    await press("Select All");
    button("1 to 50");
    await choose("Book", "Jude (NT)");

    button("All of Jude");
  });

  it("starts nothing that is missing a number or a type", async () => {
    aBackend();
    await open();
    await rewrite("Max Tokens", "0");
    for (const name of ["Create New Batch", "Rephrase All Explanations"])
      expect(isOff(name)).toBe(true);
    expect(isOff("Create Topic Batch")).toBe(false);

    await rewrite("Max Tokens", "1");
    for (const type of ["Summary", "Detailed", "Byline"]) await tick(type);
    screen.getByText("Choose at least one.");
    for (const name of [
      "Create New Batch",
      "Regenerate Content",
      "Translate All Explanations",
    ])
      expect(isOff(name)).toBe(true);
    expect(isOff("Rephrase All Explanations")).toBe(false);
  });

  it("starts one at a time", async () => {
    const backend = aBackend();
    const answered = held(backend);
    await open();
    await press("Create New Batch");
    await answer("Create Batch");

    await told(
      "status",
      "The batch for the whole Bible is being created. This takes a few minutes.",
    );
    expect(isOff("Create New Batch")).toBe(true);
    expect(isOff("Create Topic Batch")).toBe(true);
    answered();
    await waitFor(() => expect(isOff("Create New Batch")).toBe(false));
  });

  for (const [status, words] of [
    [404, "There is nothing new to write, or no text to start from."],
    [409, "No prompt is active for it."],
    [400, "was not created. Try again."],
    [500, "We couldn’t confirm that the batch for all of Genesis was created."],
    [504, "We couldn’t confirm that the batch for all of Genesis was created."],
  ] as const)
    it(`does not call it created when the answer is ${status}`, async () => {
      const backend = aBackend();
      backend.status = status;
      await open();
      await choose("Book", "Genesis (OT)");
      await press("Create New Batch");
      await answer("Create Batch");

      await told("alert", words);
      expectNone(screen.queryByText(/was created\.$/));
    });

  it("does not say that nothing started when the whole Bible got no answer", async () => {
    const backend = aBackend();
    backend.status = 500;
    await open();
    await press("Rephrase All Explanations");
    await answer("Rephrase");

    await told(
      "alert",
      "We couldn’t confirm that the batch that rephrases the whole Bible was created.",
    );
  });

  it("names every part that did not start, by reason, and never calls it created when none did", async () => {
    const backend = aBackend();
    const missed = (name: string, error: string) => ({
      success: false,
      name,
      error,
    });
    const kept = { ...missed("Jude", "Already written."), skipped: true };
    const started = { success: true };
    const create = async (results: object[], more = {}) => {
      backend.answers["POST batch-explanations"] = { results, ...more };
      await press("Create New Batch");
      await answer("Create Batch");
    };
    await open();

    await create([
      started,
      missed("Job", "Too long"),
      missed("Ruth", "No verses"),
      missed("Joel", "Too long"),
      kept,
    ]);
    await told(
      "status",
      "was created with 1 of its 4 parts: 3 parts did not start. Job, Joel: “Too long” Ruth: “No verses” 1 part had nothing new to write and was left out.",
    );

    await create([missed("Job", "Too long"), missed("Joel", "Too long"), kept]);
    await told(
      "alert",
      /The batch for the whole Bible did not start, not even in part\. “Too long”$/,
    );

    const unsure = {
      ...missed("Amos", "Look for it at OpenAI"),
      unconfirmed: true,
    };
    await create([started, missed("Job", "Too long"), unsure]);
    await told(
      "status",
      "was created with 1 of its 3 parts: 1 part did not start and 1 part could not be confirmed. Job: “Too long” Amos: “Look for it at OpenAI”",
    );

    await create([unsure]);
    await told(
      "alert",
      /We couldn’t confirm that the batch for the whole Bible started: 1 part could not be confirmed\. “Look for it at OpenAI”$/,
    );

    await create([kept, kept]);
    await told("alert", "There is nothing new to write");

    await create([started], { cancelled: true });
    await told("status", /was cancelled while it was being created\.$/);

    await create([started, missed("Job", "Too long")], { cancelled: true });
    await told(
      "status",
      "was cancelled while it was being created. Before that, 1 part did not start. Job: “Too long”",
    );
  });

  it("is still being created, and tells how it went, for someone who left and came back", async () => {
    const backend = aBackend();
    const answered = held(backend);
    await open();
    await press("Create New Batch");
    await answer("Create Batch");
    cleanup();
    await open();

    await told("status", "is being created.");
    expect(isOff("Create New Batch")).toBe(true);
    answered();
    await told("status", /The batch for the whole Bible was created\./);
    expect(isOff("Create New Batch")).toBe(false);

    cleanup();
    await open();
    expectNone(screen.queryByText(/was created/));
  });

  it("shows the translations a regeneration makes again, and always replaces", async () => {
    const backend = aBackend();
    backend.answers["POST batch-explanations/impact-preview"] = [
      { language_code: "uk", language_name: "Ukrainian", count: 25 },
    ];
    await open();
    await choose("Book", "Jude (NT)");
    await tick("Don’t replace existing explanations");
    await press("Regenerate Content");
    await dialog().findByText("Ukrainian (uk): 25 explanations");
    await answer("Regenerate");

    await told("status", "The batch that regenerates all of Jude was created.");
    expect(backend.sent[0]).toEqual([
      "POST batch-explanations/impact-preview",
      { bookName: "Jude", explanationTypes: ALL_TYPES },
    ]);
    expect(backend.sent[1][1]).toMatchObject({
      bookName: "Jude",
      skipExisting: false,
      batchType: "regenerate-book",
    });
  });

  for (const action of ["Create New Batch", "Regenerate Content"])
    it(`does not say that nothing is translated when it could not be read: ${action}`, async () => {
      const backend = aBackend();
      backend.status = 500;
      await open();
      await choose("Book", "Jude (NT)");
      await press(action);

      await dialog().findByText("Could not load the translations.");
      expectNone(dialog().queryByText(/Nothing here has been translated/));
    });

  for (const [action, answerWith, route, more] of [
    [
      "Regenerate Content",
      "Regenerate",
      "batch-explanations",
      {
        bibleVersion: "NASB1995",
        explanationTypes: ALL_TYPES,
        chapters: [2],
        skipExisting: false,
        maxOutputTokens: 50000,
        batchType: "regenerate-book",
      },
    ],
    [
      "Translate All Explanations",
      "Translate to Spanish",
      "batch-translate",
      {
        source_language_code: "en-US",
        target_language_code: "es",
        explanationTypes: ALL_TYPES,
        chapters: [2],
        skipExisting: true,
        maxOutputTokens: 50000,
      },
    ],
    [
      "Create Auto-Highlight Batch",
      "Create Batch",
      "batch-auto-highlights",
      { skipExisting: false },
    ],
  ] as const)
    it(`pays only for what was chosen: ${action}`, async () => {
      const backend = aBackend();
      backend.answers["POST batch-auto-highlights"] = { data: { id: "b" } };
      backend.answers["POST batch-explanations/impact-preview"] = [];
      await open();
      await choose("Book", "Ruth (OT)");
      await press("All of Ruth");
      await tick("2");
      await tick("Don’t replace existing explanations");
      await press(action);
      if (action.startsWith("Translate")) {
        await waitFor(() => expect(field("From").value).toBe("en-US"));
        await choose("To", "Spanish (Español)");
      }
      await answer(answerWith);

      await told("status", "was created.");
      const paid = backend.sent.filter(([asked]) => asked === `POST ${route}`);
      expect(paid.map(([, body]) => body)).toEqual([
        { type: "book", bookName: "Ruth", ...SETTINGS, ...more },
      ]);
      const previews = backend.sent.filter(([asked]) =>
        asked.endsWith("impact-preview"),
      );
      if (action === "Regenerate Content")
        expect(previews.map(([, body]) => body)).toEqual([
          { bookName: "Ruth", chapters: [2], explanationTypes: ALL_TYPES },
        ]);
    });

  it("rephrases the whole book even with chapters chosen, and says so", async () => {
    const backend = aBackend();
    backend.answers["POST batch-rephrase"] = undefined;
    await open();
    await choose("Book", "Jude (NT)");
    await press("All of Jude");
    await tick("1");
    await press("Rephrase All Explanations");
    dialog().getByRole("heading", { name: "Rephrase all of Jude?" });
    await answer("Rephrase");

    await told("alert", "There is nothing new to write");
    expect(backend.sent).toEqual([
      [
        "POST batch-rephrase",
        {
          type: "book",
          bookName: "Jude",
          ...SETTINGS,
          bibleVersion: "NASB1995",
          maxOutputTokens: 50000,
        },
      ],
    ]);
  });
});

describe("Batches: translating", () => {
  it("starts from the English there is, and names the language before it starts", async () => {
    const backend = aBackend();
    await open();
    await press("Translate All Explanations");
    await waitFor(() => expect(field("From").value).toBe("en-US"));
    expect(isOff("Translate")).toBe(true);
    await choose("To", "Spanish (Español)");
    await answer("Translate to Spanish");

    await told(
      "status",
      "The batch that translates the whole Bible to Spanish was created.",
    );
    expect(backend.sent).toEqual([
      [
        "POST batch-translate",
        {
          type: "bible",
          ...SETTINGS,
          source_language_code: "en-US",
          target_language_code: "es",
          explanationTypes: ALL_TYPES,
          skipExisting: false,
          maxOutputTokens: 50000,
        },
      ],
    ]);
  });

  it("takes a code that is not in the list, written the one way the server knows it", async () => {
    const backend = aBackend();
    await open();
    await press("Translate All Explanations");
    const code = "Or a language that is not in the list";
    await userEvent.type(field(code), "uk");
    await dialog().findByRole("button", { name: "Translate to Ukrainian" });
    await choose("To", "Spanish (Español)");
    button("Translate to Spanish");
    await userEvent.type(field(code), " pt-br");
    await answer("Translate to Brazilian Portuguese");

    await waitFor(() => expect(backend.sent).toHaveLength(1));
    expect(backend.sent[0][1].target_language_code).toBe("pt-BR");
  });

  it("refuses a code nobody speaks, and a language into itself", async () => {
    aBackend();
    await open();
    await press("Translate All Explanations");
    const code = "Or a language that is not in the list";
    for (const unknown of ["zz-top", "qq"]) {
      await rewrite(code, unknown);
      expectNone(dialog().queryByText("No language has this code."));
      await userEvent.tab();
      dialog().getByText("No language has this code.");
      expect(isOff("Translate")).toBe(true);
    }

    await rewrite(code, "en-us");
    dialog().getByText("Choose two different languages.");
    expect(isOff("Translate")).toBe(true);
  });

  it("says when the languages did not load, and makes none up", async () => {
    const backend = aBackend();
    backend.reads["/bible/languages"] = null;
    await open();
    await press("Translate All Explanations");

    await dialog().findByText("Could not load the languages.");
    expectNone(dialog().queryByLabelText("From"));
    backend.reads["/bible/languages"] = LANGUAGES;
    await answer("Try Again");
    await dialog().findByLabelText("From");
  });
});

describe("Batches: topics and highlights", () => {
  const start = async () => {
    await press("Create Topic Batch");
    return (kind: string) => choose("Topic Batch Type", kind);
  };

  it("looks for new topics in every category", async () => {
    const backend = aBackend();
    await open();
    const kind = await start();
    expect(isOff("Create Batch")).toBe(true);
    await kind("Discovery");
    expectNone(dialog().queryByLabelText("Topic Category"));
    const answered = held(backend);
    await answer("Create Batch");
    await told("status", /^The topic batch is being created\.$/);
    answered();

    await told("status", "The topic batch was created.");
    expect(backend.sent).toEqual([["POST batch-topic-discovery", SETTINGS]]);
  });

  it("reads the references of one topic", async () => {
    const backend = aBackend();
    await open();
    await (await start())("References");
    await dialog().findByRole("option", { name: "The Flood" });
    await choose("Topic (optional)", "The Flood");
    await choose("Topic Category", "Themes");
    expect(field("Topic (optional)").value).toBe("");
    await dialog().findByRole("option", { name: "The Flood" });
    expect(backend.asked.at(-1)).toBe("/topics/search?category=THEME");
    await choose("Topic (optional)", "The Flood");
    await tick("Skip topics that have references");
    await answer("Create Batch");

    await waitFor(() =>
      expect(backend.sent).toEqual([
        [
          "POST batch-topic-references",
          {
            ...SETTINGS,
            category: "THEME",
            topicId: "t1",
            skipExisting: true,
          },
        ],
      ]),
    );
  });

  it("writes the explanations in the English there is, with the references asked for", async () => {
    const backend = aBackend();
    await open();
    await (await start())("Explanations");
    await waitFor(() => expect(field("Language Code").value).toBe("en-US"));
    const references = within(
      dialog().getByRole("group", { name: /Give the AI the references/ }),
    );
    expectNone(references.queryByRole("checkbox", { name: "Byline" }));
    for (const type of ["Summary", "Detailed"])
      await userEvent.click(references.getByRole("checkbox", { name: type }));
    const types = within(
      dialog().getByRole("group", { name: "Explanation Types" }),
    );
    await userEvent.click(types.getByRole("checkbox", { name: "Summary" }));
    await answer("Create Batch");

    await waitFor(() =>
      expect(backend.sent).toEqual([
        [
          "POST batch-topic-explanations",
          {
            ...SETTINGS,
            category: "EVENT",
            languageCode: "en-US",
            explanationTypes: ["detailed", "byline"],
            includeReferencesInSummary: false,
            includeReferencesInDetailed: true,
            skipExisting: false,
          },
        ],
      ]),
    );
  });

  it("translates the topics, and keeps what was chosen when it is refused", async () => {
    const backend = aBackend();
    backend.status = 500;
    await open();
    await (await start())("Translate");
    await waitFor(() =>
      expect(field("Source Language Code").value).toBe("en-US"),
    );
    expect(isOff("Create Batch")).toBe(true);
    await userEvent.type(field("Target Language Code"), "pt-br");
    await answer("Create Batch");
    await told(
      "alert",
      "We couldn’t confirm that the topic batch was created.",
    );

    backend.status = 200;
    backend.answers["POST topics/translate-names"] = { batchId: "batch_3" };
    await press("Create Topic Batch");
    expect(field("Target Language Code").value).toBe("pt-br");
    const types = within(
      dialog().getByRole("group", { name: "Explanation Types" }),
    );
    for (const type of types.getAllByRole("checkbox"))
      await userEvent.click(type);
    expect(isOff("Create Batch")).toBe(true);
    await choose("What to Translate", "Names only");
    await answer("Create Batch");

    await told("status", "The topic batch was created.");
    const asked = {
      ...SETTINGS,
      category: "EVENT",
      source_language_code: "en-US",
      target_language_code: "pt-BR",
      skip_existing: false,
    };
    expect(backend.sent).toEqual([
      ["POST topics/translate-all", { ...asked, explanation_types: ALL_TYPES }],
      ["POST topics/translate-names", asked],
    ]);
  });

  it("does not call a translation created when there was nothing to translate", async () => {
    const backend = aBackend();
    backend.answers["POST topics/translate-all"] = {
      results: [{ success: false, skipped: true, name: "Topic names" }],
    };
    await open();
    await (await start())("Translate");
    await userEvent.type(field("Target Language Code"), "uk");
    await waitFor(() => expect(isOff("Create Batch")).toBe(false));
    await answer("Create Batch");

    await told("alert", "There is nothing new to write");
  });

  it("asks for the highlights, and says when every book already has them", async () => {
    const backend = aBackend();
    backend.answers["POST batch-auto-highlights"] = {
      data: { results: [{ success: true }] },
    };
    await open();
    await press("Create Auto-Highlight Batch");
    await answer("Create Batch");
    await told(
      "status",
      "The auto-highlight batch for the whole Bible was created.",
    );

    backend.answers["POST batch-auto-highlights"] = {
      data: { results: [{ success: false, skipped: true, name: "Job" }] },
    };
    await press("Create Auto-Highlight Batch");
    await tick("Skip the books that already have auto-highlights");
    await answer("Create Batch");
    await told("alert", "There is nothing new to write");

    const asked = { type: "bible", ...SETTINGS };
    expect(backend.sent.map(([, body]) => body)).toEqual([
      { ...asked, skipExisting: false },
      { ...asked, skipExisting: true },
    ]);
  });
});

describe("Batches: the list", () => {
  it("names each batch, and counts what is inside the ones that hold others", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = [
      batch(8, "translate-bible", {
        status: "validating",
        actual_cost: null,
        target_language_code: "uk",
      }),
      batch(7, "regenerate-book", {
        status: "partial_failure",
        book_name: "Job",
      }),
      batch(6, "topic-discovery", {
        bible_version: "N/A",
        topic_category: "all",
        actual_cost: null,
      }),
      batch(5, "bible", { status: "failed", openai_batch_id: null }),
      batch(4, "book", { status: "failed", openai_batch_id: null }),
    ];
    backend.reads["/admin/batch-summary/8"] = {
      aggregate_status: "in_progress",
      status_progress_text: "In Progress (10/66 completed)",
      total_cost: 1.23456,
    };
    await open();

    await screen.findByText("In Progress (10/66 completed)");
    expect((await cells(8)).slice(0, 6)).toEqual([
      "8",
      "Entire Bible (uk)",
      "translate-bible",
      "In Progress (10/66 completed)",
      "$1.2346",
      "June 3, 2025",
    ]);
    expect((await cells(7)).slice(1, 5)).toEqual([
      "Job (NASB1995)",
      "regenerate-book",
      "Partial failure",
      "$0.5000",
    ]);
    expect((await cells(6)).slice(1, 5)).toEqual([
      "Topic Discovery",
      "topic-discovery",
      "Completed",
      "Unknown",
    ]);
    expect((await cells(5))[3]).toBe("Failed");
    expect(backend.asked).not.toContain("/admin/batch-summary/5");
    for (const action of ["Monitor", "Details"])
      expect(isOff(`${action}: batch 4, No book (NASB1995)`)).toBe(true);
  });

  it("says when what is inside could not be counted", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = [
      batch(8, "auto-highlight-bible", { status: "in_progress" }),
    ];
    await open();

    await screen.findByText("In progress. Could not count what is inside.");
  });

  it("shows the newest 50, and more when asked", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = Array.from(
      { length: 50 },
      (_, before) => batch(100 - before, "book", { book_name: "Job" }),
    );
    await open();
    await screen.findByText("The newest 50.");
    await press("Show More");

    await waitFor(() =>
      expect(
        backend.asked.filter((path) => path.startsWith("/admin/batch-history")),
      ).toEqual([
        "/admin/batch-history?limit=50",
        "/admin/batch-history?limit=100",
      ]),
    );
    await waitFor(() => expectNone(screen.queryByText("Show More")));
  });

  it("does not look empty when it did not load", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = null;
    await open();

    await screen.findByText("Could not load the batches.");
    expectNone(screen.queryByText("No batches yet."));
  });

  it("monitors one, and says where it is", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = [
      batch(8, "bible", { status: "in_progress" }),
      batch(7, "book", { status: "in_progress", book_name: "Job" }),
    ];
    backend.reads["/admin/batch/batch_7"] = running;
    backend.answers["POST monitor-bible-batch/8"] = {
      success: true,
      summary: { status_progress_text: "Validating (0/66 processed)" },
    };
    await open();
    await rowOf(7);
    await press("Monitor: batch 7, Job (NASB1995)");
    await told("status", "Batch 7: In progress, 2 of 4 done, 1 failed.");

    backend.reads["/admin/batch/batch_7"] = notCounted;
    await press("Monitor: batch 7, Job (NASB1995)");
    await told("status", "Batch 7: Validating.");
    await press("Details: batch 7, Job (NASB1995)");
    await screen.findByText("Not counted yet");
    expectNone(screen.queryByText("0%"));

    await press("Monitor: batch 8, Entire Bible (NASB1995)");
    await told("status", "Batch 8: Validating (0/66 processed).");

    backend.answers["POST monitor-bible-batch/8"] = { success: false };
    await press("Monitor: batch 8, Entire Bible (NASB1995)");
    await told("alert", "Batch 8 could not be checked. Try again.");
  });

  it("asks before it cancels, and does not say so when it was refused", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = [
      batch(8, "bible", { status: "in_progress" }),
      batch(7, "book", { book_name: "Job" }),
    ];
    backend.answers["DELETE batch/8"] = { success: true };
    await open();
    expectNone((await rowOf(7)).queryByText("Cancel"));
    await press("Cancel: batch 8, Entire Bible (NASB1995)");
    expect(backend.sent).toEqual([]);
    await answer("Cancel Batch");
    await told("status", "Batch 8 is being cancelled.");
    expect(backend.sent.map(([route]) => route)).toEqual(["DELETE batch/8"]);

    backend.answers["DELETE batch/8"] = { success: false };
    backend.reads["/admin/batch-history"] = [batch(8, "bible")];
    await press("Cancel: batch 8, Entire Bible (NASB1995)");
    await answer("Cancel Batch");
    await told("alert", "Batch 8 was not cancelled.");
    await waitFor(() =>
      expectNone(
        screen.queryByRole("button", {
          name: "Cancel: batch 8, Entire Bible (NASB1995)",
        }),
      ),
    );
    expectFocus(button("Monitor: batch 8, Entire Bible (NASB1995)"));
  });

  it("tells what stopped inside a batch from what refused to", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = [
      batch(8, "bible", { status: "in_progress" }),
    ];
    const stop = async (stopped: number, refused: number) => {
      backend.answers["DELETE batch/8"] = { success: true, stopped, refused };
      await press("Cancel: batch 8, Entire Bible (NASB1995)");
      await answer("Cancel Batch");
    };
    await open();
    await rowOf(8);

    await stop(1, 2);
    await told(
      "status",
      "Batch 8 was cancelled in part: 1 inside it is being cancelled, and 2 would not stop.",
    );
    button("Cancel: batch 8, Entire Bible (NASB1995)");
    await stop(0, 0);
    await told("status", "Nothing inside batch 8 was running");
  });

  it("does not say that it was not cancelled when no answer came", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = [
      batch(7, "book", { status: "in_progress", book_name: "Job" }),
    ];
    backend.status = 502;
    await open();
    await rowOf(7);
    await press("Cancel: batch 7, Job (NASB1995)");
    await answer("Cancel Batch");

    await told("alert", "We couldn’t confirm that batch 7 was cancelled.");
  });

  it("asks OpenAI once for each time someone looks", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = [
      batch(7, "book", { status: "in_progress", book_name: "Job" }),
    ];
    backend.reads["/admin/batch/batch_7"] = running;
    const looked = () =>
      backend.asked.filter((path) => path === "/admin/batch/batch_7").length;
    await open();
    await rowOf(7);
    await press("Details: batch 7, Job (NASB1995)");
    await screen.findByText("2 of 4 done, 1 failed");
    expect(looked()).toBe(1);

    backend.reads["/admin/batch/batch_7"] = { ...running, completed: 3 };
    await press("Monitor: batch 7, Job (NASB1995)");
    await screen.findByText("3 of 4 done, 1 failed");
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    await waitFor(() =>
      expect(isOff("Monitor: batch 7, Job (NASB1995)")).toBe(false),
    );

    expect(looked()).toBe(2);

    backend.reads["/admin/batch-history"] = [
      batch(7, "book", { status: "completed", book_name: "Job" }),
    ];
    backend.reads["/admin/batch/batch_7"] = {
      ...running,
      status: "completed",
      completed: 4,
      failed: 0,
    };
    await press("Monitor: batch 7, Job (NASB1995)");
    await waitFor(async () => expect((await cells(7))[3]).toBe("Completed"));
    await screen.findByText("4 of 4 done");

    expect(looked()).toBe(3);
  });

  it("reads again the open details of a book when monitoring the whole Bible finds that it moved on", async () => {
    const backend = aBackend();
    const inside = (status: string) => [
      batch(7, "book", { status, book_name: "Job" }),
    ];
    backend.reads["/admin/batch-history"] = [
      batch(8, "bible", { status: "in_progress" }),
    ];
    backend.reads["/admin/batch-children/8"] = inside("in_progress");
    backend.reads["/admin/batch/batch_7"] = running;
    await open();
    await rowOf(8);
    await press("Details: batch 8, Entire Bible (NASB1995)");
    await rowOf(7);
    await press("Details: batch 7, Job (NASB1995)");
    await screen.findByText("2 of 4 done, 1 failed");

    backend.reads["/admin/batch-children/8"] = inside("completed");
    backend.reads["/admin/batch/batch_7"] = {
      ...running,
      status: "completed",
      completed: 4,
      failed: 0,
    };
    backend.answers["POST monitor-bible-batch/8"] = {
      success: true,
      summary: { status_progress_text: "Completed (1/1)" },
    };
    await press("Monitor: batch 8, Entire Bible (NASB1995)");

    await screen.findByText("4 of 4 done");
    expect((await cells(7))[3]).toBe("Completed");
  });

  it("says which parts of the whole Bible did not start, after the page was left", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = [
      batch(8, "bible", {
        status: "failed",
        error_file_content: "Job: Too long",
      }),
    ];
    backend.reads["/admin/batch-children/8"] = [];
    await open();
    await rowOf(8);
    await press("Details: batch 8, Entire Bible (NASB1995)");

    expect(field("Parts Not Known to Have Started").value).toBe(
      "Job: Too long",
    );
    await screen.findByText(
      "Nothing inside this batch is known to have started.",
    );
  });

  it("opens the batches inside a batch, each with its own actions", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = [batch(8, "bible")];
    backend.reads["/admin/batch-children/8"] = [
      batch(9, "book", { status: "in_progress", book_name: "Job" }),
    ];
    await open();
    await rowOf(8);
    await press("Details: batch 8, Entire Bible (NASB1995)");
    await screen.findByText("Inside batch 8: 1");
    button("Cancel: batch 9, Job (NASB1995)");

    await press("Hide details: batch 8, Entire Bible (NASB1995)");
    expectNone(screen.queryByText("Inside batch 8: 1"));
  });

  it("opens what OpenAI says of a batch, its errors, and the translations made after it", async () => {
    const backend = aBackend();
    backend.reads["/admin/batch-history"] = [
      batch(7, "regenerate-book", {
        book_name: "Job",
        error_file_content: "line 1: too long",
      }),
    ];
    backend.reads["/admin/batch/batch_7"] = running;
    backend.reads["/admin/batch-children/7"] = [
      batch(9, "auto-translate", {
        status: "failed",
        book_name: "Job",
        target_language_code: "uk",
      }),
    ];
    await open();
    await rowOf(7);
    await press("Details: batch 7, Job (NASB1995)");

    await screen.findByText("2 of 4 done, 1 failed");
    screen.getByText("50%");
    expect(field("Error File Content").value).toBe("line 1: too long");
    await screen.findByText("Translations made again after 7");
    expect((await cells(9))[3]).toBe("Failed");
  });

  it("reads the list again when asked, and says that the active ones are being checked", async () => {
    const backend = aBackend();
    await open();
    await screen.findByText("No batches yet.");
    await press("Monitor All Active Batches");
    await told("status", "The active batches are being checked.");
    backend.reads["/admin/batch-history"] = [batch(9, "bible")];
    await waitFor(() => expect(isOff("Refresh")).toBe(false));
    await press("Refresh");

    await rowOf(9);
    expect(backend.sent).toEqual([["POST batches/monitor-all", undefined]]);
  });
});
