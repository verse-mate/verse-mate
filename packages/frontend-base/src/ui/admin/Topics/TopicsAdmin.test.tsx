import { describe, expect, it } from "bun:test";
import {
  apiAnswers,
  expectFocus,
  screen,
  userEvent,
  waitFor,
  within,
} from "../../../test/dom";
import { openSection } from "../frame/section.test-helpers";

const { TopicsAdmin } = await import("./TopicsAdmin");

const HOPE = {
  topic_id: "hope",
  name: "Hope",
  description: "God’s promises",
  category: "THEME",
  sort_order: 8,
  is_active: false,
};

const BIRTH = {
  topic_id: "birth",
  name: "The Birth of Jesus",
  description: null,
  category: "EVENT",
  sort_order: null,
  is_active: true,
};

function aBackend() {
  const backend = {
    status: 200,
    listFails: false,
    hold: Promise.resolve(),
    answer: { success: true } as object,
    sent: [] as [string, unknown][],
  };
  apiAnswers(async (path, init) => {
    const { method = "GET", body } = init ?? {};
    if (method === "GET")
      return /^\/admin\/topics\/?$/.test(path)
        ? Response.json(
            { topics: [HOPE, BIRTH] },
            { status: backend.listFails ? 500 : 200 },
          )
        : undefined;
    backend.sent.push([
      `${method} ${path}`,
      body ? JSON.parse(String(body)) : null,
    ]);
    await backend.hold;
    return Response.json(backend.answer, { status: backend.status });
  });
  return backend;
}

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;

const press = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));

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
  openSection("/admin/topics", <TopicsAdmin />);
  await screen.findByRole("button", { name: "Edit Hope" });
};

describe("Topics", () => {
  it("changes only what was changed in a topic", async () => {
    const backend = aBackend();
    await open();

    await press("Edit Hope");
    expectFocus(screen.getByRole("heading", { name: "Edit Hope" }));
    await userEvent.clear(field("Sort Order (optional)"));
    await press("Save Topic");

    await waitFor(() => expect(told("status")).toEqual(["Hope was saved."]));
    expect(backend.sent).toEqual([
      [
        "PUT /admin/topics/hope",
        {
          name: "Hope",
          description: "God’s promises",
          category: "THEME",
          sort_order: null,
          is_active: false,
        },
      ],
    ]);
    screen.getByRole("heading", { name: "Create New Topic" });
    expect(field("Name").value).toBe("");
  });

  it("creates a topic, and keeps it written when it is refused", async () => {
    const backend = aBackend();
    backend.status = 400;
    await open();
    await userEvent.type(field("Name"), "The Flood");

    await press("Create Topic");
    await waitFor(() =>
      expect(told("alert")).toEqual(["The Flood was not created. Try again."]),
    );
    expect(field("Name").value).toBe("The Flood");

    backend.status = 200;
    await press("Create Topic");
    await waitFor(() =>
      expect(told("status")).toEqual(["The Flood was created."]),
    );
    expect(backend.sent.at(-1)).toEqual([
      "POST /admin/topics",
      {
        name: "The Flood",
        description: null,
        category: "EVENT",
        sort_order: null,
        is_active: true,
      },
    ]);
  });

  it("asks before it deletes a topic", async () => {
    const backend = aBackend();
    await open();

    await press("Delete The Birth of Jesus");
    expect(screen.getByRole("dialog").textContent).toContain(
      "Delete The Birth of Jesus?",
    );
    expect(backend.sent).toEqual([]);
    await answer("Delete");

    await waitFor(() =>
      expect(told("status")).toEqual(["The Birth of Jesus was deleted."]),
    );
    expect(backend.sent).toEqual([["DELETE /admin/topics/birth", null]]);
    expectFocus(screen.getByRole("heading", { name: "Existing Topics" }));
  });

  it("asks before it sorts a category, and says how many were sorted", async () => {
    const backend = aBackend();
    backend.answer = { success: true, sortedCount: 1, total: 1 };
    await open();

    await press("Sort Events Chronologically");
    await answer("Sort");
    await waitFor(() =>
      expect(told("status")).toEqual(["Events were sorted, 1 in all."]),
    );
    expect(backend.sent).toEqual([
      ["POST /admin/topics/sort-chronologically", { category: "EVENT" }],
    ]);

    backend.answer = { success: true, sortedCount: 2, total: 3 };
    await press("Sort Themes Alphabetically");
    await answer("Sort");
    await waitFor(() =>
      expect(told("status")).toEqual([
        "The AI placed 2 of 3 themes. The others keep the number they had.",
      ]),
    );

    backend.answer = { success: true, message: "No topics found in category" };
    await press("Sort Parables Chronologically");
    await answer("Sort");
    await waitFor(() =>
      expect(told("status")).toEqual(["There are no active parables to sort."]),
    );
  });

  it("saves once, and leaves alone the topic that was opened meanwhile", async () => {
    const backend = aBackend();
    const { promise, resolve } = Promise.withResolvers<void>();
    await open();
    await press("Edit Hope");
    backend.hold = promise;
    await press("Save Topic");
    await press("Save Topic");

    await press("Edit The Birth of Jesus");
    await userEvent.type(field("Description (optional)"), "In Bethlehem");
    resolve();

    await waitFor(() => expect(told("status")).toEqual(["Hope was saved."]));
    screen.getByRole("heading", { name: "Edit The Birth of Jesus" });
    expect(field("Description (optional)").value).toBe("In Bethlehem");
    expect(backend.sent).toHaveLength(1);
  });

  it("takes no changes while a topic is created, so that it is not created twice", async () => {
    const backend = aBackend();
    const { promise, resolve } = Promise.withResolvers<void>();
    await open();
    await userEvent.type(field("Name"), "Joy");
    backend.hold = promise;
    await press("Create Topic");
    await userEvent.type(field("Name"), " and Peace");
    await userEvent.selectOptions(field("Category"), "Parable");
    resolve();

    await waitFor(() => expect(told("status")).toEqual(["Joy was created."]));
    expect(field("Name").value).toBe("");
  });

  it("says that a topic was not deleted, or not sorted, when it is refused", async () => {
    aBackend().status = 409;
    await open();

    await press("Delete Hope");
    await answer("Delete");
    await waitFor(() =>
      expect(told("alert")).toEqual(["Hope was not deleted. Try again."]),
    );
    screen.getByRole("button", { name: "Edit Hope" });

    await press("Sort Events Chronologically");
    await answer("Sort");
    await waitFor(() =>
      expect(told("alert")).toEqual(["Events were not sorted. Try again."]),
    );
  });

  it("does not take topics that did not load for no topics", async () => {
    aBackend().listFails = true;
    openSection("/admin/topics", <TopicsAdmin />);

    await screen.findByText("Could not load the topics.");
    expect(screen.queryByText("No topics yet.")).toBeNull();
  });
});
