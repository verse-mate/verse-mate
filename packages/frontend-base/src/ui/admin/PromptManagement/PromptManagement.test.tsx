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

const { PromptManagement } = await import("./PromptManagement");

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
    system: [system(5, "system"), system(1, "translate")] as object[] | null,
    user: [
      template(1, "summary"),
      template(2, "byline"),
      template(7, "topic-references"),
      template(8, "summary", { template_name: "Shorter", status: "inactive" }),
      template(9, "jesus-topic-brief"),
      template(10, "topic-summary"),
    ],
    status: 200,
    hold: Promise.resolve(),
    sent: [] as [string, unknown][],
  };
  apiAnswers(async (path, init) => {
    const { method = "GET", body } = init ?? {};
    if (method === "GET") {
      if (path === "/admin/prompts/user") return Response.json(backend.user);
      if (path === "/admin/prompts/system")
        return backend.system
          ? Response.json(backend.system)
          : Response.json({}, { status: 500 });
      return undefined;
    }
    backend.sent.push([
      `${method} ${path.replace("/admin/prompts/", "")}`,
      body ? JSON.parse(String(body)) : null,
    ]);
    await backend.hold;
    return Response.json({}, { status: backend.status });
  });
  return backend;
}

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;

const press = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));

const dialog = () => screen.getByRole("dialog");
const answer = (name: string) =>
  userEvent.click(within(dialog()).getByRole("button", { name }));

const rewrite = async (label: string, text: string) => {
  await userEvent.clear(field(label));
  await userEvent.type(field(label), text);
};

const told = (role: "alert" | "status") =>
  screen
    .queryAllByRole(role)
    .map((region) => region.textContent)
    .filter(Boolean);

const rowsUnder = (title: string) => {
  const part = screen.getByRole("heading", { name: title }).parentElement;
  return within(part as HTMLElement)
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      [...row.querySelectorAll("td")]
        .slice(0, 3)
        .map((cell) => cell.textContent)
        .join(", "),
    );
};

const open = async () => {
  openSection("/admin/prompts", <PromptManagement />);
  await screen.findByRole("button", { name: "View Shorter" });
};

describe("Prompts", () => {
  it("lists the prompts of each part, in the order they were written", async () => {
    aBackend();
    await open();

    expect(rowsUnder("System Prompts")).toEqual([
      "1, translate, Active, default",
      "5, system, Active",
    ]);
    expect(rowsUnder("User Prompts for Explanations")).toEqual([
      "1, summary_template, Active, default",
      "2, byline_template, Active, default",
      "8, Shorter, Inactive",
    ]);
    expect(rowsUnder("User Prompts for Topics")).toEqual([
      "7, topic-references_template, Active",
      "10, topic-summary_template, Active",
    ]);
  });

  it("offers for a default only what the API allows", async () => {
    aBackend();
    await open();

    screen.getByRole("button", { name: "View summary_template" });
    for (const action of ["Edit", "Delete"])
      expectNone(
        screen.queryByRole("button", { name: `${action} summary_template` }),
      );
    screen.getByRole("button", { name: "Edit Shorter" });
    screen.getByRole("button", { name: "Delete Shorter" });
  });

  it("shows the whole text of a prompt, and goes from there to editing it", async () => {
    aBackend();
    await open();

    await press("View summary_template");
    within(dialog()).getByText("Write the summary of {bookName}.");
    expectNone(within(dialog()).queryByRole("button", { name: "Edit" }));
    await answer("Close");
    expectFocus(screen.getByRole("button", { name: "View summary_template" }));

    await press("View Shorter");
    await answer("Edit");
    expectNone(screen.queryByRole("dialog"));
    expectFocus(screen.getByRole("heading", { name: "Edit Shorter" }));
  });

  it("saves the text of a prompt, and keeps what was written when it is refused", async () => {
    const backend = aBackend();
    backend.status = 400;
    await open();

    await press("Edit system");
    expect(field("Prompt").value).toBe("What to do for system.");
    await rewrite("Prompt", "Explain it well.");
    await press("Save");
    await waitFor(() =>
      expect(told("alert")).toEqual(["system was not saved. Try again."]),
    );
    expect(field("Prompt").value).toBe("Explain it well.");

    backend.status = 200;
    await press("Save");
    await waitFor(() => expect(told("status")).toEqual(["system was saved."]));
    expect(backend.sent.at(-1)).toEqual([
      "PUT system/5",
      { prompt: "Explain it well.", started_from: "What to do for system." },
    ]);
    screen.getByRole("heading", { name: "System Prompts" });
  });

  it("saves a user prompt where user prompts are kept", async () => {
    const backend = aBackend();
    await open();

    await press("Edit Shorter");
    await rewrite("Prompt", "Shorter still.");
    await press("Save");

    await waitFor(() => expect(told("status")).toEqual(["Shorter was saved."]));
    expect(backend.sent).toEqual([
      [
        "PUT user/8",
        {
          prompt_template: "Shorter still.",
          started_from: "Write the summary of {bookName}.",
        },
      ],
    ]);
  });

  it("starts a new prompt from the active one of its type, until it is written", async () => {
    const backend = aBackend();
    await open();

    await press("Create User Prompt");
    expect(field("Explanation Type").value).toBe("detailed");
    expect(field("Prompt").value).toBe("");
    await userEvent.selectOptions(field("Explanation Type"), "summary");
    expect(field("Template Name").value).toBe("summary_template");
    expect(field("Prompt").value).toBe("Write the summary of {bookName}.");
    expect(
      within(field("Explanation Type"))
        .getAllByRole("option")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "summary",
      "byline",
      "detailed",
      "topic-discovery",
      "topic-references",
      "topic-summary",
      "topic-byline",
      "topic-detailed",
    ]);

    await userEvent.selectOptions(field("Explanation Type"), "byline");
    expect(field("Template Name").value).toBe("byline_template");
    expect(field("Prompt").value).toBe("Write the byline of {bookName}.");

    await rewrite("Template Name", "Mine");
    await rewrite("Prompt", "My own.");
    await userEvent.selectOptions(field("Explanation Type"), "summary");
    expect(field("Template Name").value).toBe("Mine");
    expect(field("Prompt").value).toBe("My own.");

    await press("Create");
    await waitFor(() =>
      expect(told("status")).toEqual([
        "Mine was created. It is not active yet.",
      ]),
    );
    expect(backend.sent).toEqual([
      [
        "POST user",
        {
          template_name: "Mine",
          explanation_type: "summary",
          prompt_template: "My own.",
        },
      ],
    ]);
  });

  it("says why a second prompt of a type is refused", async () => {
    const backend = aBackend();
    backend.status = 409;
    await open();

    await press("Create System Prompt");
    expect(field("Prompt").value).toBe("What to do for system.");
    await press("Create");

    await waitFor(() =>
      expect(told("alert")).toEqual([
        "There is already a system prompt, and only one of each type is kept.",
      ]),
    );
    expect(backend.sent).toEqual([
      ["POST system", { prompt: "What to do for system." }],
    ]);
  });

  it("starts a topic prompt with a type that has none, and creates that one", async () => {
    const backend = aBackend();
    await open();

    await press("Create Topic Prompt");
    expect(field("Explanation Type").value).toBe("topic-discovery");
    await rewrite("Prompt", "Find the topics.");
    await press("Create");
    await waitFor(() => expect(told("status")).toHaveLength(1));
    expect(backend.sent).toEqual([
      [
        "POST user",
        {
          template_name: "New User Prompt",
          explanation_type: "topic-discovery",
          prompt_template: "Find the topics.",
        },
      ],
    ]);

    await press("Create Topic Prompt");

    await press("Cancel");
    screen.getByRole("heading", { name: "User Prompts for Topics" });
  });

  it("asks before it deletes, and says when the one in use would go", async () => {
    const backend = aBackend();
    await open();

    await press("Delete Shorter");
    expect(dialog().textContent).not.toContain("in use");
    await answer("Cancel");

    await press("Delete system");
    expect(dialog().textContent).toContain(
      "It is the one in use, so the AI has none to work with until another one of its type is active.",
    );
    expect(backend.sent).toEqual([]);
    await answer("Delete");
    await waitFor(() =>
      expect(told("status")).toEqual(["system was deleted."]),
    );
    expect(backend.sent).toEqual([["DELETE system/5", null]]);
    expectFocus(document.getElementById("main") as HTMLElement);
  });

  it("asks before it sets a prompt as active, and offers it only when it is not", async () => {
    const backend = aBackend();
    await open();
    const setActive = (name: string) =>
      screen.getByRole("button", { name: `Set ${name} as active` });
    expect(setActive("system").getAttribute("aria-disabled")).toBe("true");

    await userEvent.click(setActive("Shorter"));
    await answer("Set as Active");

    await waitFor(() =>
      expect(told("status")).toEqual(["Shorter is now active."]),
    );
    expect(backend.sent).toEqual([["PUT user/8/status", { status: "active" }]]);
  });

  it("asks before it restores the defaults", async () => {
    const backend = aBackend();
    await open();

    await press("Restore Default Prompts");
    expect(backend.sent).toEqual([]);
    await answer("Restore");

    await waitFor(() =>
      expect(told("status")).toEqual(["The default prompts are active again."]),
    );
    expect(backend.sent).toEqual([["POST restore-defaults", null]]);
  });

  it("says that the prompts did not load, and reads them again", async () => {
    const backend = aBackend();
    const { system: known } = backend;
    backend.system = null;
    openSection("/admin/prompts", <PromptManagement />);
    await waitFor(() =>
      expect(told("alert")[0]).toContain("Could not load the prompts."),
    );

    backend.system = known;
    await press("Try Again");
    await screen.findByRole("button", { name: "View Shorter" });
  });

  it("saves once, and takes no text it would lose while it saves", async () => {
    const backend = aBackend();
    const { promise, resolve } = Promise.withResolvers<void>();
    await open();
    await press("Edit Shorter");
    await rewrite("Prompt", "In one line.");
    backend.hold = promise;
    await press("Save");
    await press("Save");

    await userEvent.type(field("Prompt"), " Or two.");
    expect(field("Prompt").value).toBe("In one line.");
    resolve();

    await waitFor(() => expect(told("status")).toEqual(["Shorter was saved."]));
    expect(backend.sent).toHaveLength(1);
  });

  it("keeps the text when someone else changed the prompt meanwhile", async () => {
    const backend = aBackend();
    backend.status = 409;
    await open();
    await press("Edit Shorter");
    await rewrite("Prompt", "In one line.");
    await press("Save");

    await waitFor(() =>
      expect(told("alert")).toEqual([
        "Someone else changed Shorter after you opened it, so it was not saved. Copy your text, cancel, and edit it again.",
      ]),
    );
    expect(field("Prompt").value).toBe("In one line.");
  });

  it("says that nothing changed when a deletion, an activation or a restore is refused", async () => {
    aBackend().status = 404;
    await open();

    for (const [button, confirm, sentence] of [
      ["Delete Shorter", "Delete", "Shorter was not deleted. Try again."],
      [
        "Set Shorter as active",
        "Set as Active",
        "Shorter was not set as active. Try again.",
      ],
      [
        "Restore Default Prompts",
        "Restore",
        "The default prompts were not restored. Try again.",
      ],
    ]) {
      await press(button);
      await answer(confirm);
      await waitFor(() => expect(told("alert")).toEqual([sentence]));
    }
  });
});
