import { describe, expect, it } from "bun:test";
import {
  apiAnswers,
  screen,
  userEvent,
  waitFor,
  within,
} from "../../../test/dom";
import { openSection } from "../frame/section.test-helpers";

const { AutoHighlights } = await import("./AutoHighlights");

const READER = "ana@example.test";

const COMFORT = {
  theme_id: 5,
  name: "Comfort",
  color: "pink",
  description: "Comfort and encouragement",
  priority: 5,
  is_active: true,
  default_relevance_threshold: 3,
};

const HERS = {
  theme_id: 5,
  theme_name: "Comfort",
  theme_color: "pink",
  is_enabled: true,
  relevance_threshold: 5,
  admin_override: false,
  default_relevance_threshold: 3,
};

function aBackend() {
  const backend = {
    status: 200,
    hold: Promise.resolve(),
    themesFail: false,
    enabled: true as boolean | null,
    theme: { ...COMFORT },
    hers: { ...HERS },
    sent: [] as [string, unknown][],
  };
  const answer = (data: unknown) => Response.json({ success: true, data });
  apiAnswers(async (path, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (init?.method === "PATCH") {
      backend.sent.push([path, body]);
      await backend.hold;
      if (backend.status === 200) {
        if (path.includes("highlight-themes"))
          Object.assign(backend.theme, body);
        if (body.default_relevance_threshold)
          backend.hers.default_relevance_threshold =
            body.default_relevance_threshold;
        if (path.includes("user-theme")) Object.assign(backend.hers, body);
        if (path.includes("settings")) backend.enabled = body.default_enabled;
      }
      return Response.json({ success: true }, { status: backend.status });
    }
    if (path.endsWith("/highlight-themes/all"))
      return backend.themesFail
        ? new Response(null, { status: 500 })
        : answer([backend.theme]);
    if (path.endsWith("/default-enabled"))
      return backend.enabled === null
        ? new Response(null, { status: 500 })
        : answer({ default_enabled: backend.enabled });
    if (path.endsWith("/admin/users"))
      return Response.json([
        { id: "ana", email: READER, firstName: "Ana", lastName: "Reis" },
      ]);
    if (path.endsWith("/user-theme-preferences/ana"))
      return answer([backend.hers]);
    return undefined;
  });
  return backend;
}

const press = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;

const told = (role: "alert" | "status") =>
  screen
    .queryAllByRole(role)
    .map((region) => region.textContent)
    .filter(Boolean);

const saysDone = (sentence: string) =>
  waitFor(() => expect(told("status")).toEqual([sentence]));

const open = async () => {
  openSection("/admin/auto-highlights", <AutoHighlights />);
  await screen.findByRole("table");
  await screen.findByRole("option", { name: `${READER} (Ana Reis)` });
};

describe("Auto-Highlights", () => {
  it("turns a theme off and changes its relevance", async () => {
    const backend = aBackend();
    await open();

    await userEvent.selectOptions(field("Default relevance of Comfort"), "4");
    await saysDone("The default relevance of Comfort is now 4.");
    expect(field("Default relevance of Comfort").value).toBe("4");

    await press("Deactivate Comfort");
    await saysDone("Comfort is no longer active.");
    await screen.findByRole("button", { name: "Activate Comfort" });
    expect(backend.sent).toEqual([
      ["/admin/highlight-themes/5", { default_relevance_threshold: 4 }],
      ["/admin/highlight-themes/5", { is_active: false }],
    ]);
  });

  it("says that nothing changed when it is refused", async () => {
    const backend = aBackend();
    backend.status = 400;
    await open();

    await userEvent.selectOptions(field("Default relevance of Comfort"), "1");

    await waitFor(() =>
      expect(told("alert")).toEqual([
        "Nothing changed for Comfort. Try again.",
      ]),
    );
    expect(field("Default relevance of Comfort").value).toBe("3");
  });

  it("saves the default for new people only when it was changed", async () => {
    const backend = aBackend();
    await open();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save.getAttribute("aria-disabled")).toBe("true");

    await userEvent.click(field("Enable Auto-Highlights by Default"));
    await userEvent.click(save);

    await saysDone("Auto-highlights are now off by default.");
    expect(backend.sent).toEqual([
      [
        "/admin/auto-highlight-settings/default-enabled",
        { default_enabled: false },
      ],
    ]);
    expect(save.getAttribute("aria-disabled")).toBe("true");
  });

  it("does not show a default it could not read", async () => {
    const backend = aBackend();
    backend.enabled = null;
    await open();

    await screen.findByText("Could not load the default.");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("changes the themes of one person", async () => {
    const backend = aBackend();
    await open();
    await userEvent.selectOptions(field("Select User"), "ana");
    const comfort = within(
      await screen.findByRole("group", { name: "Comfort" }),
    );
    const relevance = () =>
      comfort.getByLabelText("Relevance") as HTMLSelectElement;
    expect(relevance().value).toBe("3");

    await userEvent.selectOptions(relevance(), "2");
    await saysDone(`Comfort was saved for ${READER}.`);
    expect(relevance().value).toBe("2");
    expect(
      (comfort.getByLabelText("Use Custom Relevance") as HTMLInputElement)
        .checked,
    ).toBe(true);

    await userEvent.click(comfort.getByLabelText("Enabled"));
    await waitFor(() => expect(relevance().disabled).toBe(true));
    expect(backend.sent).toEqual([
      [
        "/admin/user-theme-preferences/ana/5",
        { relevance_threshold: 2, admin_override: true },
      ],
      ["/admin/user-theme-preferences/ana/5", { is_enabled: false }],
    ]);
  });

  it("shows a new default to the person that is open", async () => {
    aBackend();
    await open();
    await userEvent.selectOptions(field("Select User"), "ana");
    const comfort = within(
      await screen.findByRole("group", { name: "Comfort" }),
    );
    const relevance = comfort.getByLabelText("Relevance") as HTMLSelectElement;
    expect(relevance.value).toBe("3");

    await userEvent.selectOptions(field("Default relevance of Comfort"), "4");

    await waitFor(() => expect(relevance.value).toBe("4"));
  });

  it("takes no other change while one is being saved, and says so", async () => {
    const backend = aBackend();
    const { promise, resolve } = Promise.withResolvers<void>();
    await open();
    await userEvent.selectOptions(field("Select User"), "ana");
    const comfort = within(
      await screen.findByRole("group", { name: "Comfort" }),
    );
    const enabled = comfort.getByLabelText("Enabled") as HTMLInputElement;
    backend.hold = promise;

    await userEvent.click(comfort.getByLabelText("Use Custom Relevance"));
    expect(enabled.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(enabled);
    expect(enabled.checked).toBe(true);
    await userEvent.selectOptions(field("Default relevance of Comfort"), "4");
    await userEvent.selectOptions(field("Default relevance of Comfort"), "5");

    resolve();
    await waitFor(() =>
      expect(enabled.hasAttribute("aria-disabled")).toBe(false),
    );
    expect(backend.sent).toEqual([
      ["/admin/user-theme-preferences/ana/5", { admin_override: true }],
      ["/admin/highlight-themes/5", { default_relevance_threshold: 4 }],
    ]);
  });

  it("does not take themes that did not load for no themes", async () => {
    aBackend().themesFail = true;
    openSection("/admin/auto-highlights", <AutoHighlights />);

    await screen.findByText("Could not load the themes.");
    expect(screen.queryByText("No themes yet.")).toBeNull();
  });
});
