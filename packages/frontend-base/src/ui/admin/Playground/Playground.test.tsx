import { beforeEach, describe, expect, it } from "bun:test";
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

const { Playground } = await import("./Playground");

const KEPT_AT = "versemate_playground_state";

const system = (id: number, type: string, more: object = {}) => ({
  prompt_id: id,
  prompt_type: type,
  prompt: `What to do for ${type}.`,
  status: "active",
  is_default: id < 4,
  ...more,
});

const template = (id: number, type: string, more: object = {}) => ({
  id,
  template_name: `${type}_template`,
  explanation_type: type,
  prompt_template: `Write the ${type} of {bookName}.`,
  status: "active",
  is_default: id < 4,
  ...more,
});

function aBackend() {
  const backend = {
    system: [system(5, "system"), system(4, "translate")] as object[] | null,
    user: [
      template(1, "summary"),
      template(2, "byline"),
      template(7, "topic-references"),
      template(8, "summary", { template_name: "Shorter", status: "inactive" }),
    ],
    active: {} as Record<string, string | null>,
    asked: [] as string[],
    result: "## A result",
    status: 200,
    sent: [] as [string, any][],
    hold: Promise.resolve(),
  };
  apiAnswers(async (path, init) => {
    const { method = "GET", body } = init ?? {};
    const { pathname, searchParams } = new URL(path, "http://localhost");
    if (method === "GET") {
      if (pathname === "/admin/prompts/user")
        return Response.json(backend.user);
      if (pathname === "/admin/prompts/system")
        return backend.system
          ? Response.json(backend.system)
          : Response.json({}, { status: 500 });
      if (pathname !== "/admin/prompts/explanation/existing") return undefined;
      const place = `${searchParams.get("book_name")} ${searchParams.get("chapter_number")} ${searchParams.get("explanation_type")}`;
      backend.asked.push(place);
      const text = backend.active[place];
      return text === null
        ? Response.json({}, { status: 500 })
        : new Response(text ?? "", {
            headers: { "content-type": "text/plain" },
          });
    }
    backend.sent.push([
      `${method} ${pathname.replace("/admin/prompts/", "")}`,
      JSON.parse(String(body)),
    ]);
    await backend.hold;
    return Response.json(
      { result: backend.result },
      { status: backend.status },
    );
  });
  return backend;
}

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;

const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) => userEvent.click(button(name));
const isOff = (name: string) =>
  button(name).getAttribute("aria-disabled") === "true";

const choose = (label: string, option: string) =>
  userEvent.selectOptions(field(label), option);

const rewrite = async (label: string, text: string) => {
  await userEvent.clear(field(label));
  await userEvent.type(field(label), text);
};

const answer = (name: string) =>
  userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name }),
  );

const told = (role: "alert" | "status") =>
  screen
    .queryAllByRole(role)
    .map((region) => region.textContent)
    .filter(Boolean);

const open = async () => {
  openSection("/admin/playground", <Playground />);
  await screen.findByLabelText("System Prompt Name");
};

beforeEach(() => localStorage.clear());

describe("Playground", () => {
  it("starts from the prompts in use, and runs them as they are", async () => {
    const backend = aBackend();
    backend.active["Hebrews 1 summary"] = "What readers see";
    await open();

    expect(field("System Prompt Text").value).toBe("What to do for system.");
    expect(field("User Prompt Text").value).toBe(
      "Write the summary of {bookName}.",
    );
    await press("Run");

    await screen.findByRole("heading", { name: "A result" });
    await screen.findByText("What readers see");
    expect(backend.sent).toEqual([
      [
        "POST playground",
        {
          system_prompt: "What to do for system.",
          user_prompt: "Write the summary of {bookName}.",
          prompt_type: "summary",
          book_name: "Hebrews",
          chapter_number: 1,
          bible_version: "NASB1995",
          model: "gpt-6.1-sol",
          effort: "medium",
          send_chapter_context: false,
          max_output_tokens: 50000,
        },
      ],
    ]);
    expect(told("status")).toEqual(["The result for Hebrews 1 is ready."]);
    await waitFor(() =>
      expectFocus(screen.getByRole("heading", { name: /^Result/, level: 2 })),
    );
  });

  it("sends what was changed, and compares with the same explanation", async () => {
    const backend = aBackend();
    await open();

    await rewrite("System Prompt Text", "Be brief.");
    await choose("User Prompt Name", "byline_template (byline)");
    await choose("Book", "Psalms");
    await choose("Chapter", "Chapter 119");
    await choose("Model", "GPT-6 Luna");
    await choose("Effort", "Low");
    await rewrite("Max Tokens", "900");
    await userEvent.click(field("Send Chapter Context"));
    await press("Run");

    await screen.findByText("Psalms 119 has no active byline.");
    expect(backend.sent[0][1]).toEqual({
      system_prompt: "Be brief.",
      user_prompt: "Write the byline of {bookName}.",
      prompt_type: "byline",
      book_name: "Psalms",
      chapter_number: 119,
      bible_version: "NASB1995",
      model: "gpt-6-luna",
      effort: "low",
      send_chapter_context: true,
      max_output_tokens: 900,
    });
    screen.getByText("Psalms 119, GPT-6 Luna, low effort");

    await choose("Book", "Jude");
    expect(field("Chapter").value).toBe("1");
    screen.getByText("Psalms 119 has no active byline.");
    await press("Run");
    await screen.findByText("Jude 1 has no active byline.");
    expect(backend.sent[1][1].chapter_number).toBe(1);
  });

  it("asks once while the AI works, and never without a text or a limit", async () => {
    const backend = aBackend();
    const { promise, resolve } = Promise.withResolvers<void>();
    backend.hold = promise;
    await open();

    await userEvent.clear(field("User Prompt Text"));
    expect(isOff("Run")).toBe(true);
    await press("Reset summary_template");
    for (const wrong of ["{Backspace}", "0", "2.5"]) {
      await userEvent.clear(field("Max Tokens"));
      await userEvent.type(field("Max Tokens"), wrong);
      expect(isOff("Run")).toBe(true);
      expect(told("alert")).toEqual(["Write a whole number, 1 or more."]);
    }
    await rewrite("Max Tokens", "10");
    await press("Run");
    await press("Running");
    expect(backend.sent).toHaveLength(1);

    resolve();
    await screen.findByRole("heading", { name: "A result" });
    expect(isOff("Run")).toBe(false);
  });

  it("keeps the last result when the next one is refused, and says so", async () => {
    const backend = aBackend();
    await open();
    await press("Run");
    await screen.findByRole("heading", { name: "A result" });

    backend.status = 400;
    await press("Run");
    await waitFor(() =>
      expect(told("alert")).toEqual([
        "Hebrews 1 was not run. Check the texts and the settings, then try again.",
      ]),
    );
    screen.getByRole("heading", { name: "A result" });

    backend.status = 504;
    await press("Run");
    await waitFor(() =>
      expect(told("alert")).toEqual([
        "No answer arrived for Hebrews 1. It may still have used the AI. Try again.",
      ]),
    );
  });

  it("says when the AI answered with nothing", async () => {
    aBackend().result = "";
    await open();
    await press("Run");

    await screen.findByText(/The AI answered with no text/);
  });

  it("saves a prompt after showing what changes in it", async () => {
    const backend = aBackend();
    await open();
    expect(isOff("Save system")).toBe(true);

    await rewrite("System Prompt Text", "What to do for everyone.");
    await press("Save system");
    const question = screen.getByRole("dialog", { name: "Save system?" });
    expect(question.textContent).toContain("What to do for system.");
    expect(question.textContent).toContain("What to do for everyone.");
    expect(backend.sent).toEqual([]);

    backend.system = [
      system(5, "system", { prompt: "What to do for everyone." }),
    ];
    await answer("Save");
    await waitFor(() => expect(told("status")).toEqual(["system was saved."]));
    expect(backend.sent).toEqual([
      [
        "PUT system/5",
        {
          prompt: "What to do for everyone.",
          started_from: "What to do for system.",
        },
      ],
    ]);
    expect(isOff("Save system")).toBe(true);
    expect(isOff("Reset system")).toBe(true);
    expect(field("System Prompt Text").value).toBe("What to do for everyone.");

    backend.system = [system(5, "system", { prompt: "Changed in Prompts." })];
    await open();
    expect(field("System Prompt Text").value).toBe("Changed in Prompts.");
  });

  it("keeps the text when a prompt is not saved", async () => {
    const backend = aBackend();
    backend.status = 404;
    await open();

    await choose("User Prompt Name", "Shorter (summary, inactive)");
    await rewrite("User Prompt Text", "In one line.");
    await press("Save Shorter");
    await answer("Save");

    await waitFor(() =>
      expect(told("alert")).toEqual([
        "Shorter was not saved. Your text is still here. Try again.",
      ]),
    );
    expect(backend.sent).toEqual([
      [
        "PUT user/8",
        {
          prompt_template: "In one line.",
          started_from: "Write the summary of {bookName}.",
        },
      ],
    ]);
    expect(field("User Prompt Text").value).toBe("In one line.");
    expect(isOff("Save Shorter")).toBe(false);
  });

  it("offers no saving for a default, which the API refuses", async () => {
    aBackend();
    await open();

    expectNone(screen.queryByRole("button", { name: "Save summary_template" }));
    screen.getByText(/A default prompt can be changed here to try it/);
  });

  it("finds each changed text again, after another prompt and after a new visit", async () => {
    aBackend();
    await open();
    await rewrite("User Prompt Text", "Mine for the summary.");
    await choose("User Prompt Name", "Shorter (summary, inactive)");
    await rewrite("User Prompt Text", "Mine for the shorter one.");
    await choose("User Prompt Name", "summary_template (summary)");
    expect(field("User Prompt Text").value).toBe("Mine for the summary.");
    await choose("Book", "Ruth");
    await choose("Chapter", "Chapter 3");

    await open();
    expect(field("User Prompt Text").value).toBe("Mine for the summary.");
    expect(field("Book").value).toBe("Ruth");
    expect(field("Chapter").value).toBe("3");
    await press("Reset summary_template");
    expect(field("User Prompt Text").value).toBe(
      "Write the summary of {bookName}.",
    );
    await choose("User Prompt Name", "Shorter (summary, inactive)");
    expect(field("User Prompt Text").value).toBe("Mine for the shorter one.");
  });

  it("follows a prompt changed somewhere else when nothing was changed here", async () => {
    const backend = aBackend();
    await open();
    await userEvent.type(field("System Prompt Text"), "x{Backspace}");

    backend.system = [system(5, "system", { prompt: "New from Prompts." })];
    await open();
    expect(field("System Prompt Text").value).toBe("New from Prompts.");
  });

  it("opens what the old page had kept, without what is no longer offered", async () => {
    localStorage.setItem(
      KEPT_AT,
      JSON.stringify({
        selectedPromptType: "system",
        selectedSystemPrompt: 5,
        selectedUserPrompt: 8,
        bookName: "Obadiah",
        chapterNumber: 9,
        model: "gpt-5",
        maxOutputTokens: null,
        editableSystemPrompt: "Half written.",
        editableUserPrompt: "",
      }),
    );
    const backend = aBackend();
    await open();

    expect(field("System Prompt Text").value).toBe("Half written.");
    expect(field("User Prompt Name").value).toBe("8");
    expect(field("User Prompt Text").value).toBe(
      "Write the summary of {bookName}.",
    );
    expect(field("Book").value).toBe("Obadiah");
    expect(field("Chapter").value).toBe("1");
    await press("Run");
    await screen.findByRole("heading", { name: "A result" });
    expect(backend.sent[0][1]).toMatchObject({
      chapter_number: 1,
      model: "gpt-6.1-sol",
      max_output_tokens: 50000,
    });
  });

  it("opens when what was kept can’t be read", async () => {
    localStorage.setItem(KEPT_AT, "{half");
    aBackend();
    await open();

    expect(field("Book").value).toBe("Hebrews");
  });

  it("translates the active explanation, which can never be saved as a prompt", async () => {
    const backend = aBackend();
    backend.active["Hebrews 1 summary"] = "The Son is greater.";
    await open();
    await choose("System Prompt Name", "translate");

    await waitFor(() =>
      expect(field("Text").value).toBe("The Son is greater."),
    );
    await userEvent.type(field("Text"), " Amen.");
    expect(isOff("Run")).toBe(true);
    await userEvent.type(field("Translate to"), "pt-br");
    expectNone(screen.queryByRole("button", { name: /^Save summary/ }));
    expectNone(screen.queryByLabelText("Send Chapter Context"));
    await press("Run");
    await screen.findByRole("heading", { name: "A result" });
    expect(backend.sent[0][1]).toMatchObject({
      system_prompt: "What to do for translate.",
      user_prompt: "The Son is greater. Amen.",
      prompt_type: "translate",
      target_language_code: "pt-BR",
      explanation_type: "summary",
    });

    expect(
      within(field("Explanation"))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["summary", "byline"]);
    await choose("Explanation", "byline");
    await screen.findByText(
      "There is no active byline of Hebrews 1, so write the text here.",
    );
    expect(field("Text").value).toBe("");
    await choose("System Prompt Name", "system");
    expect(field("User Prompt Text").value).toBe(
      "Write the byline of {bookName}.",
    );
  });

  it("offers another try when the active explanation does not load", async () => {
    const backend = aBackend();
    backend.active["Hebrews 1 summary"] = null;
    await open();
    await choose("System Prompt Name", "translate");

    await screen.findByText("Could not load the active summary of Hebrews 1.");
    backend.active["Hebrews 1 summary"] = "The Son is greater.";
    await press("Try Again");
    await waitFor(() =>
      expect(field("Text").value).toBe("The Son is greater."),
    );
  });

  it("asks for no explanation of a topic", async () => {
    const backend = aBackend();
    await open();
    await choose(
      "User Prompt Name",
      "topic-references_template (topic-references)",
    );
    await press("Run");

    await screen.findByRole("heading", { name: "A result" });
    expect(backend.asked).toEqual([]);
    expectNone(screen.queryByRole("heading", { name: "Active Explanation" }));
  });

  it("offers another try when the prompts do not load", async () => {
    const backend = aBackend();
    backend.system = null;
    openSection("/admin/playground", <Playground />);
    await screen.findByText("Could not load the prompts.");

    backend.system = [system(5, "system")];
    await press("Try Again");
    await screen.findByLabelText("System Prompt Name");
  });

  it("does not take for a change what the old page kept as it was", async () => {
    localStorage.setItem(
      KEPT_AT,
      JSON.stringify({
        selectedPromptType: "system",
        selectedSystemPrompt: 5,
        selectedUserPrompt: 8,
        editableSystemPrompt: "What to do for system.\r\n",
        editableUserPrompt: "Write the summary of {bookName}.",
      }),
    );
    const backend = aBackend();
    await open();
    expect(isOff("Reset system")).toBe(true);

    backend.system = [system(5, "system", { prompt: "New from Prompts." })];
    await open();
    expect(field("System Prompt Text").value).toBe("New from Prompts.");
  });

  it("does not open as a prompt the explanation the old page was translating", async () => {
    localStorage.setItem(
      KEPT_AT,
      JSON.stringify({
        selectedPromptType: "translate",
        selectedSystemPrompt: 4,
        selectedUserPrompt: 8,
        editableSystemPrompt: "Translate it well.",
        editableUserPrompt: "The Son is greater.",
      }),
    );
    aBackend();
    await open();
    expect(field("System Prompt Text").value).toBe("Translate it well.");

    await choose("System Prompt Name", "system");
    expect(field("User Prompt Name").value).toBe("8");
    expect(field("User Prompt Text").value).toBe(
      "Write the summary of {bookName}.",
    );
  });

  it("shows what a text changes now when someone else changed the prompt first", async () => {
    const backend = aBackend();
    await open();
    await rewrite("System Prompt Text", "Mine.");
    backend.status = 409;
    backend.system = [system(5, "system", { prompt: "Theirs." })];
    await press("Save system");
    await answer("Save");

    await waitFor(() =>
      expect(told("alert")).toEqual([
        "Someone else changed system after you opened it, so it was not saved. Your text is still here. Press Save again to see what it changes now.",
      ]),
    );
    expect(field("System Prompt Text").value).toBe("Mine.");
    await press("Save system");
    expect(screen.getByRole("dialog").textContent).toContain("Theirs.");
  });
});
