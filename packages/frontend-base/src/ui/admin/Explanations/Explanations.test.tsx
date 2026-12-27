import { describe, expect, it } from "bun:test";
import {
  apiAnswers,
  expectFocus,
  expectNone,
  screen,
  userEvent,
  waitFor,
  within,
} from "../../../test/dom";
import { openSection } from "../frame/section.test-helpers";

const { Explanations } = await import("./Explanations");

const LANGUAGES = [
  { language_code: "pt-BR", name: "Portuguese", native_name: "Português" },
  { language_code: "en-US", name: "English", native_name: "English" },
];

const explanation = (id: number, more: object = {}) => ({
  explanation_id: id,
  type: "summary",
  explanation: `What Ruth did, told ${id} times.`,
  is_active: true,
  created_by_admin: false,
  version: 1,
  created_at: "2024-03-04T12:00:00.000Z",
  language_code: "en-US",
  ...more,
});

function aBackend() {
  const backend = {
    languages: LANGUAGES as object[] | null,
    status: 200,
    hold: Promise.resolve(),
    answer: {} as object,
    total: 1,
    pages: true,
    asked: [] as string[],
    sent: [] as [string, unknown][],
  };
  apiAnswers(async (path, init) => {
    const { method = "GET", body } = init ?? {};
    if (path === "/admin/explanations/languages")
      return backend.languages
        ? Response.json(backend.languages)
        : Response.json({}, { status: 500 });
    if (method === "GET") {
      const { pathname, searchParams } = new URL(path, "http://api");
      if (!/^\/admin\/explanations\/?$/.test(pathname)) return undefined;
      const { bookName, chapter, languageCode, isBibleBatch, offset } =
        Object.fromEntries(searchParams);
      backend.asked.push(
        [
          isBibleBatch === "true"
            ? "the whole Bible"
            : `${bookName} ${chapter}`,
          languageCode,
          offset,
        ].join(", "),
      );
      if (offset !== "0" && !backend.pages)
        return Response.json({}, { status: 500 });
      return Response.json({
        explanations: backend.total ? [explanation(100 + Number(offset))] : [],
        total: backend.total,
      });
    }
    backend.sent.push([
      `${method} ${path.replace("/admin/explanations/", "")}`,
      JSON.parse(String(body)),
    ]);
    await backend.hold;
    return Response.json(backend.answer, { status: backend.status });
  });
  return backend;
}

const RUTH = {
  isBibleBatch: false,
  languageCode: "en-US",
  bookName: "Ruth",
  chapter: "all",
};

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;

const choose = (label: string, option: string) =>
  userEvent.selectOptions(field(label), option);

const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) => userEvent.click(button(name));
const isOff = (name: string) =>
  button(name).getAttribute("aria-disabled") === "true";

const dialog = () => screen.getByRole("dialog");
const answer = (name: string) =>
  userEvent.click(within(dialog()).getByRole("button", { name }));

const told = (role: "alert" | "status") =>
  screen
    .queryAllByRole(role)
    .map((region) => region.textContent)
    .filter(Boolean);

const open = async () => {
  openSection("/admin/explanations", <Explanations />);
  await screen.findByLabelText("Book");
};

const openRuth = async () => {
  await open();
  await choose("Book", "Ruth");
  await screen.findByRole("button", { name: "Explanation 100" });
};

describe("Explanations", () => {
  it("asks for nothing, and can change nothing, before a book is chosen", async () => {
    const backend = aBackend();
    await open();

    screen.getByText("Choose a book, or the whole Bible.");
    expect(backend.asked).toEqual([]);
    for (const name of [
      "Delete Inactive",
      "Set Default as Active",
      "Set Active as Default",
      "Set Active Version",
    ])
      expect(isOff(name)).toBe(true);
    expect(isOff("Refresh Language Stats")).toBe(false);
  });

  it("shows the book, the chapter and the language chosen", async () => {
    const backend = aBackend();
    await openRuth();
    await choose("Chapter", "Chapter 3");
    await choose("Language", "Portuguese (Português)");
    await waitFor(() =>
      expect(backend.asked).toEqual([
        "Ruth all, en-US, 0",
        "Ruth 3, en-US, 0",
        "Ruth 3, pt-BR, 0",
      ]),
    );

    await choose("Book", "Jude");
    await waitFor(() =>
      expect(backend.asked.at(-1)).toBe("Jude all, pt-BR, 0"),
    );
    expect(field("Chapter").value).toBe("all");

    await choose("Book", "The whole Bible");
    await waitFor(() =>
      expect(backend.asked.at(-1)).toBe("the whole Bible, pt-BR, 0"),
    );
  });

  it("starts in any English there is, or else in the first language", async () => {
    const backend = aBackend();
    backend.languages = [LANGUAGES[0]];
    await openRuth();
    expect(backend.asked).toEqual(["Ruth all, pt-BR, 0"]);

    backend.languages = [
      LANGUAGES[0],
      { language_code: "en", name: "English", native_name: "English" },
    ];
    await openRuth();
    expect(backend.asked.at(-1)).toBe("Ruth all, en, 0");
  });

  it("says that the languages did not load, and reads them again", async () => {
    const backend = aBackend();
    backend.languages = null;
    openSection("/admin/explanations", <Explanations />);
    await waitFor(() =>
      expect(told("alert")[0]).toContain("Could not load the languages."),
    );

    backend.languages = LANGUAGES;
    await press("Try Again");
    await screen.findByLabelText("Language");
  });

  it("opens the whole text of an explanation, and returns to its row", async () => {
    aBackend();
    await openRuth();

    await press("Explanation 100");
    within(dialog()).getByText("What Ruth did, told 100 times.");
    within(dialog()).getByText("March 4, 2024", { exact: false });
    await answer("Close");

    expectNone(screen.queryByRole("dialog"));
    expectFocus(button("Explanation 100"));
  });

  it("goes from page to page, and keeps the way back when one does not load", async () => {
    const backend = aBackend();
    backend.total = 120;
    await openRuth();
    screen.getByText("Page 1 of 3");
    expect(isOff("Previous")).toBe(true);

    await press("Next");
    await screen.findByRole("button", { name: "Explanation 150" });
    screen.getByText("Page 2 of 3");

    backend.pages = false;
    await press("Next");
    await waitFor(() =>
      expect(told("alert")[0]).toContain("Could not load the explanations."),
    );
    await press("Previous");
    await screen.findByRole("button", { name: "Explanation 150" });
  });

  it("starts from the first page when something else is chosen", async () => {
    const backend = aBackend();
    backend.total = 120;
    await openRuth();
    await press("Next");
    await screen.findByText("Page 2 of 3");

    await choose("Chapter", "Chapter 2");

    await screen.findByText("Page 1 of 3");
    expect(backend.asked.at(-1)).toBe("Ruth 2, en-US, 0");
  });

  it("asks before it deletes, says how many went, and reads the list again", async () => {
    const backend = aBackend();
    backend.answer = { deletedCount: 1 };
    backend.total = 120;
    await openRuth();
    await press("Next");
    await screen.findByText("Page 2 of 3");
    const read = backend.asked.length;

    await press("Delete Inactive");
    expect(dialog().textContent).toContain("All of Ruth, in English.");
    expect(backend.sent).toEqual([]);
    await answer("Delete");

    await waitFor(() =>
      expect(told("status")).toEqual([
        "All of Ruth, in English: 1 inactive explanation was deleted.",
      ]),
    );
    expect(backend.sent).toEqual([["DELETE inactive", RUTH]]);
    await screen.findByText("Page 1 of 3");
    await waitFor(() =>
      expect(backend.asked.slice(read)).toContain("Ruth all, en-US, 0"),
    );
  });

  it("sets the default as active, and the active as default, for what was chosen", async () => {
    const backend = aBackend();
    await openRuth();

    backend.answer = { activatedCount: 0 };
    await press("Set Default as Active");
    await answer("Set as Active");
    await waitFor(() =>
      expect(told("status")).toEqual([
        "All of Ruth, in English: There is no default here, so nothing changed.",
      ]),
    );

    await choose("Book", "The whole Bible");
    backend.answer = { promotedCount: 1189 };
    await press("Set Active as Default");
    expect(dialog().textContent).toContain("The whole Bible, in English.");
    await answer("Set as Default");
    await waitFor(() =>
      expect(told("status")).toEqual([
        "The whole Bible, in English: 1,189 explanations are now the default.",
      ]),
    );
    expect(backend.sent).toEqual([
      ["POST set-defaults-active", RUTH],
      [
        "POST set-active-as-default",
        { isBibleBatch: true, languageCode: "en-US", chapter: "all" },
      ],
    ]);
  });

  it("sets a version as active, and says when one of them has no such version", async () => {
    const backend = aBackend();
    backend.answer = { updatedCount: 4 };
    await openRuth();
    await choose("Chapter", "Chapter 3");
    await userEvent.type(field("Version"), "2");

    await press("Set Active Version");
    expect(dialog().textContent).toContain("Set version 2 as active?");
    expect(dialog().textContent).toContain("Ruth 3, in English.");
    await answer("Set as Active");
    await waitFor(() =>
      expect(told("status")).toEqual([
        "Ruth 3, in English: Version 2 is now active, for 4 explanations.",
      ]),
    );
    expect(backend.sent).toEqual([
      ["POST set-specific-version-active", { ...RUTH, chapter: 3, version: 2 }],
    ]);

    backend.status = 409;
    await press("Set Active Version");
    await answer("Set as Active");
    await waitFor(() =>
      expect(told("alert")).toEqual([
        "Ruth 3, in English: Not every explanation here has a version 2, so nothing changed.",
      ]),
    );
  });

  it("takes only a whole number as a version", async () => {
    aBackend();
    await openRuth();
    expect(isOff("Set Active Version")).toBe(true);

    for (const [written, off] of [
      ["0", true],
      ["1.5", true],
      ["2", false],
    ] as const) {
      await userEvent.clear(field("Version"));
      await userEvent.type(field("Version"), written);
      expect(isOff("Set Active Version")).toBe(off);
    }
  });

  it("reads the languages again after it refreshes their stats", async () => {
    const backend = aBackend();
    backend.answer = { success: true };
    await open();
    backend.languages = [
      ...LANGUAGES,
      { language_code: "es", name: "Spanish", native_name: "Español" },
    ];

    await press("Refresh Language Stats");

    await screen.findByRole("option", { name: "Spanish (Español)" });
    expect(told("status")).toEqual(["The language stats were refreshed."]);
  });

  it("deletes once, and says when nothing went and when that is not known", async () => {
    const backend = aBackend();
    const { promise, resolve } = Promise.withResolvers<void>();
    await openRuth();
    backend.hold = promise;
    backend.status = 400;
    await press("Delete Inactive");
    await answer("Delete");
    await press("Delete Inactive");
    await press("Set Default as Active");
    expectNone(screen.queryByRole("dialog"));
    resolve();
    await waitFor(() =>
      expect(told("alert")).toEqual([
        "All of Ruth, in English: Nothing was deleted. Try again.",
      ]),
    );
    expect(backend.sent).toHaveLength(1);

    backend.status = 504;
    await press("Delete Inactive");
    await answer("Delete");
    await waitFor(() =>
      expect(told("alert")).toEqual([
        "All of Ruth, in English: We couldn’t confirm that the inactive ones were deleted. Look at the list before you try again.",
      ]),
    );
  });
});
