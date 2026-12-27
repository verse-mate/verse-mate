import { afterEach, describe, expect, it } from "bun:test";
import {
  apiAnswers,
  expectFocus,
  screen,
  userEvent,
  waitFor,
  within,
} from "../../../test/dom";
import { openSection } from "../frame/section.test-helpers";

const { DailyVerses } = await import("./DailyVerses");

const HOPE = { id: "tag-hope", slug: "hope", label: "Hope" };

const aVerse = (id: string, more = {}) => ({
  id,
  book_id: 45,
  chapter_number: 8,
  verse_start: 28,
  verse_end: 30,
  note: "On hope",
  is_active: true,
  tags: [HOPE],
  ...more,
});

function aBackend() {
  const backend = {
    status: 200,
    listFails: false,
    hold: Promise.resolve(),
    sent: [] as [string, unknown][],
  };
  apiAnswers(async (path, init) => {
    const { method = "GET", body } = init ?? {};
    const [address] = path.split("?");
    if (method !== "GET") {
      backend.sent.push([
        `${method} ${address}`,
        body ? JSON.parse(String(body)) : null,
      ]);
      await backend.hold;
      return Response.json({ success: true }, { status: backend.status });
    }
    if (/daily-verses\/history/.test(address))
      return Response.json({
        history: [{ ...aVerse("pick"), pick_date: "2026-12-25T03:00:00.000Z" }],
      });
    if (/daily-verse-tags/.test(address))
      return Response.json({ tags: [HOPE] });
    if (/daily-verses/.test(address) && backend.listFails)
      return Response.json({}, { status: 500 });
    if (/daily-verses/.test(address))
      return Response.json({
        items: [
          aVerse("one"),
          aVerse("two", { chapter_number: 9, is_active: false }),
        ],
        total: 2,
      });
    return undefined;
  });
  return backend;
}

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;

const fill = async (label: string, text: string) => {
  await userEvent.clear(field(label));
  if (text) await userEvent.type(field(label), text);
};

const press = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));

const told = (role: "alert" | "status") =>
  screen
    .queryAllByRole(role)
    .map((region) => region.textContent)
    .filter(Boolean);

const open = async () => {
  openSection("/admin/daily-verses", <DailyVerses />);
  await screen.findByRole("button", { name: "Edit 45:8:28-30" });
  await screen.findByLabelText("Hope");
};

const { TZ } = process.env;
afterEach(() => {
  process.env.TZ = TZ ?? "UTC";
});

describe("Daily Verses", () => {
  it("adds a verse and starts over", async () => {
    const backend = aBackend();
    await open();
    await fill("Book ID (1 to 66)", "19");
    await fill("Chapter", "23");
    await fill("Note (optional)", "  ");
    await userEvent.click(field("Hope"));

    await press("Add Verse");

    await waitFor(() => expect(told("status")).toEqual(["19:23:1 was added."]));
    expect(backend.sent).toEqual([
      [
        "POST /admin/daily-verses",
        {
          book_id: 19,
          chapter_number: 23,
          verse_start: 1,
          verse_end: null,
          note: null,
          is_active: true,
          tag_ids: ["tag-hope"],
        },
      ],
    ]);
    expect(field("Book ID (1 to 66)").value).toBe("1");
    expect(field("Hope").checked).toBe(false);
  });

  it("keeps what is typed when it is refused, and says why", async () => {
    const backend = aBackend();
    await open();
    await fill("Chapter", "99");

    for (const [status, sentence] of [
      [
        400,
        "There is no 1:99:1 in the NASB 1995. Check the book, the chapter and the verses.",
      ],
      [422, "1:99:1 was not added. Try again."],
      [
        500,
        "We couldn’t confirm that 1:99:1 was added. Check it here before you try again.",
      ],
    ] as const) {
      backend.status = status;
      await press("Add Verse");
      await waitFor(() => expect(told("alert")).toEqual([sentence]));
      expect(field("Chapter").value).toBe("99");
    }
  });

  it("does not send a verse that ends before it starts", async () => {
    const backend = aBackend();
    await open();
    await fill("Verse start", "5");
    await fill("Verse end (optional)", "4");

    await press("Add Verse");

    expect(told("alert")).toEqual(["This is before the first verse."]);
    expectFocus(field("Verse end (optional)"));
    expect(backend.sent).toEqual([]);
  });

  it("changes a verse from the list, which can be cancelled", async () => {
    const backend = aBackend();
    await open();

    await press("Edit 45:8:28-30");
    const heading = screen.getByRole("heading", { name: "Edit 45:8:28-30" });
    expectFocus(heading);
    await press("Cancel");
    expect(field("Note (optional)").value).toBe("");

    await press("Edit 45:8:28-30");
    await fill("Verse end (optional)", "");
    await press("Save Verse");

    await waitFor(() => expect(told("status")).toEqual(["45:8:28 was saved."]));
    expect(backend.sent).toEqual([
      [
        "PUT /admin/daily-verses/one",
        {
          book_id: 45,
          chapter_number: 8,
          verse_start: 28,
          verse_end: null,
          note: "On hope",
          is_active: true,
          tag_ids: ["tag-hope"],
        },
      ],
    ]);
    screen.getByRole("heading", { name: "Add Verse" });
  });

  it("asks before it takes a verse out of the rotation", async () => {
    const backend = aBackend();
    await open();
    const inactive = screen.getByRole("button", { name: "Delete 45:9:28-30" });
    expect(inactive.getAttribute("aria-disabled")).toBe("true");

    await press("Delete 45:8:28-30");
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    await waitFor(() =>
      expect(told("status")).toEqual(["45:8:28-30 left the rotation."]),
    );
    expect(backend.sent).toEqual([["DELETE /admin/daily-verses/one", null]]);
  });

  it("adds a tag, unless its slug is taken or has another form", async () => {
    const backend = aBackend();
    await open();
    await fill("Label", "Lament");

    for (const [slug, sentence] of [
      ["Two words", "Use small letters, numbers and hyphens."],
      ["hope", "There is already a tag with this slug."],
    ]) {
      await fill("Slug", slug);
      await press("Add Tag");
      expect(told("alert")).toEqual([sentence]);
    }
    expect(backend.sent).toEqual([]);

    await fill("Slug", "lament");
    await press("Add Tag");

    await waitFor(() =>
      expect(told("status")).toEqual(["The tag Lament was added."]),
    );
    expect(backend.sent).toEqual([
      ["POST /admin/daily-verse-tags", { slug: "lament", label: "Lament" }],
    ]);
  });

  it("shows the day each verse was picked for, west of Greenwich too", async () => {
    process.env.TZ = "America/Los_Angeles";
    aBackend();
    await open();

    expect(
      (await screen.findByText("December 25, 2026")).closest("tr")?.textContent,
    ).toBe("December 25, 202645:8:28-30");
  });

  it("saves once, and leaves alone the verse that was opened meanwhile", async () => {
    const backend = aBackend();
    const { promise, resolve } = Promise.withResolvers<void>();
    await open();
    await press("Edit 45:8:28-30");
    backend.hold = promise;
    await press("Save Verse");
    await press("Save Verse");

    await press("Edit 45:9:28-30");
    await fill("Note (optional)", "On mercy");
    resolve();

    await waitFor(() =>
      expect(told("status")).toEqual(["45:8:28-30 was saved."]),
    );
    screen.getByRole("heading", { name: "Edit 45:9:28-30" });
    expect(field("Note (optional)").value).toBe("On mercy");
    expect(backend.sent).toHaveLength(1);
  });

  it("takes no changes while a verse is added, so that it is not added twice", async () => {
    const backend = aBackend();
    const { promise, resolve } = Promise.withResolvers<void>();
    await open();
    backend.hold = promise;
    await press("Add Verse");
    await userEvent.type(field("Note (optional)"), "For the next one");
    expect(field("Note (optional)").value).toBe("");
    resolve();

    await waitFor(() => expect(told("status")).toEqual(["1:1:1 was added."]));
    await userEvent.type(field("Note (optional)"), "For the next one");
    expect(field("Note (optional)").value).toBe("For the next one");
  });

  it("says that a verse is still in the rotation when that is refused", async () => {
    aBackend().status = 404;
    await open();
    await press("Delete 45:8:28-30");
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    await waitFor(() =>
      expect(told("alert")).toEqual([
        "45:8:28-30 is still in the rotation. Try again.",
      ]),
    );
  });

  it("does not take verses that did not load for no verses", async () => {
    aBackend().listFails = true;
    openSection("/admin/daily-verses", <DailyVerses />);

    await screen.findByText("Could not load the verses.");
    expect(screen.queryByText("No verses yet.")).toBeNull();
  });
});
