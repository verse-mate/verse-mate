import { describe, expect, it } from "bun:test";
import { screen, userEvent, waitFor, within } from "../../../test/dom";

const {
  aBackend,
  aReported,
  anItem,
  decidedBy,
  minutesAgo,
  named,
  openAdmin,
  expectFocus,
  expectNone,
} = await import("./moderation.test-helpers");

const moderationLink = (name: string) =>
  screen.findByRole("link", { name, exact: true } as never);

const rows = (list = "Waiting") =>
  within(screen.getByRole("list", { name: list }))
    .getAllByRole("button")
    .map((row) => row.textContent);

const queueLoaded = () => screen.findByRole("list", { name: "Waiting" });

describe("the queue", () => {
  const dana = () =>
    anItem({
      ...named("Dana Whitfield"),
      kind: "help",
      rule: null,
      urgent: true,
      asks_wrote: true,
      body: "Words nobody should read in a list",
      opened_at: minutesAgo(65),
      choices: ["answered"],
    });
  const marcus = () =>
    aReported({
      ...named("Marcus Bell"),
      opened_at: minutesAgo(9 * 60),
      reports: [
        { reason: "hatred", note: "A note for the team", at: minutesAgo(9) },
        { reason: "insult", note: null, at: minutesAgo(8) },
      ],
    });

  it("says who, why and for how long, and no words, note or picture", async () => {
    aBackend(dana(), marcus());
    openAdmin("/admin/moderation");
    await queueLoaded();

    expect(rows()).toEqual([
      "UrgentHelp was offered1 hourDana WhitfieldMay be in danger",
      "Reported comment9 hoursMarcus BellHatred, insult or bullying",
    ]);
    expectNone(document.querySelector("main img"));
    expect(screen.getByText("Choose an item to read it")).toBeDefined();
  });

  it("goes through the rows with the arrows and opens one with Enter", async () => {
    const item = marcus();
    aBackend(dana(), item);
    const admin = openAdmin("/admin/moderation");
    const [first, second] = within(await queueLoaded()).getAllByRole("button");

    first.focus();
    await userEvent.keyboard("{ArrowDown}");
    expectFocus(second);
    await userEvent.keyboard("{Enter}");

    expect(admin.address()).toBe(`/admin/moderation/${item.id}`);
    const heading = await screen.findByRole("heading", {
      name: "Reported comment by Marcus",
    });
    expectFocus(heading);
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(document.title).toBe(
      "Reported comment by Marcus · Moderation · VerseMate Admin",
    );
  });

  it("does not move the list when new items arrive", async () => {
    const backend = aBackend(marcus());
    const admin = openAdmin("/admin/moderation");
    await queueLoaded();

    backend.items = [dana(), ...backend.items, anItem()];
    await admin.aMinuteLater();

    const told = (await screen.findByText("2 new")).closest("[role=status]");
    expect(rows()).toHaveLength(1);
    await userEvent.click(
      within(told as HTMLElement).getByRole("button", { name: "Show" }),
    );
    expect(rows()).toHaveLength(3);
    expectNone(screen.queryByText("2 new"));
    expectFocus(screen.getByRole("button", { name: /Dana Whitfield/ }));
  });

  it("never says that nothing waits when it does not load", async () => {
    const backend = aBackend();
    backend.fails = ["/items"];
    openAdmin("/admin/moderation");

    await screen.findByRole("heading", { name: "Couldn’t load the queue" });
    expect(screen.getByText("Something urgent may be waiting.")).toBeDefined();
    expectNone(screen.queryByText("Nothing is waiting"));

    backend.fails = [];
    backend.items = [marcus()];
    await userEvent.click(screen.getByRole("button", { name: "Try Again" }));
    await queueLoaded();
    expect(rows()).toHaveLength(1);
  });

  it("stops saying that nothing waits when it can no longer tell", async () => {
    const backend = aBackend(
      anItem({ decisions: [decidedBy("Grace Lin", "keep_refused")] }),
    );
    const admin = openAdmin("/admin/moderation");
    await screen.findByRole("heading", { name: "Nothing is waiting" });
    expect(
      await screen.findByText(
        /^The last decision: Grace kept a comment refused, today at /,
      ),
    ).toBeDefined();

    backend.fails = ["/items"];
    await admin.aMinuteLater();

    await screen.findByRole("heading", { name: "Couldn’t load the queue" });
    expectNone(screen.queryByText("Nothing is waiting"));
  });
});

describe("the number beside Moderation", () => {
  it("is in every section, and warns when something is urgent", async () => {
    const backend = aBackend(anItem(), anItem());
    const admin = openAdmin("/admin/feature-flags");
    const calm = await moderationLink("Moderation, 2 waiting");
    expect(calm.textContent).toBe("Moderation2");
    expect(calm.querySelectorAll("svg")).toHaveLength(1);

    backend.items = [anItem({ urgent: true }), ...backend.items];
    await admin.aMinuteLater();

    const warning = await moderationLink("Moderation, 3 waiting, 1 urgent");
    expect(warning.querySelectorAll("svg")).toHaveLength(2);
  });

  it("tells nothing waiting from not checked", async () => {
    const backend = aBackend();
    const admin = openAdmin("/admin/feature-flags");
    const none = await moderationLink("Moderation");
    expect(none.textContent).toBe("Moderation");
    expect(none.querySelectorAll("svg")).toHaveLength(1);

    backend.fails = ["/count"];
    await admin.aMinuteLater();

    const unknown = await moderationLink(
      "Moderation, could not check what waits",
    );
    expect(unknown.textContent).toBe("Moderation");
    expect(unknown.querySelectorAll("svg")).toHaveLength(2);
    expect(screen.getByText("The flags")).toBeDefined();
  });

  it("leaves it to the page in the queue itself", async () => {
    const backend = aBackend(anItem());
    const admin = openAdmin("/admin/moderation");
    await queueLoaded();

    backend.fails = ["/count", "/items"];
    await admin.aMinuteLater();

    await moderationLink("Moderation");
    expect(screen.getByText("Couldn’t check for new items")).toBeDefined();
    expect(rows()).toHaveLength(1);
  });
});

describe("the decided items", () => {
  it("are found by name or email, and say when there is none", async () => {
    const backend = aBackend(
      aReported({
        ...named("Owen Pratt"),
        decisions: [decidedBy("Grace Lin", "remove", { stopped: true })],
      }),
      anItem({
        ...named("Noah Kim"),
        kind: "help",
        rule: null,
        decisions: [decidedBy("Sam Ortiz", "answered", { wrote: true })],
      }),
      anItem({
        person: null,
        body: null,
        erased_at: minutesAgo(1),
        decisions: [decidedBy("Sam Ortiz", "keep_refused")],
      }),
    );
    openAdmin("/admin/moderation/decided");
    await screen.findByRole("list", { name: "Decided" });
    const told = rows("Decided").map((row) =>
      row?.replace(/\d+:\d+ [AP]M/, "·"),
    );
    expect(told).toEqual([
      "Reported comment·Owen PrattRemoved, and stopped from commenting, by Grace",
      "Help was offered·Noah KimAnswered, someone wrote, by Sam",
      "Refused comment·Kept refused, by Sam. Words erased",
    ]);

    const field = screen.getByRole("searchbox", {
      name: "Search by name or email",
    });
    await userEvent.type(field, "PRATT");
    expect(await screen.findByText("1 decision found")).toBeDefined();
    expect(rows("Decided")).toHaveLength(1);

    await userEvent.clear(field);
    await userEvent.type(field, "nobody");
    await screen.findByText("Nobody by that name or email");
    expect(backend.sent.every(({ path }) => path === "/decided")).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(rows("Decided")).toHaveLength(3));
    expectFocus(field);
  });
});

describe("the restricted people", () => {
  const someone = (name: string) => ({
    person: { id: name.split(" ")[0], name, email: `${name[0]}@example.test` },
    by: "Grace Lin",
    at: minutesAgo(3),
  });
  const open = async () => {
    const backend = aBackend();
    backend.people = {
      stopped: [{ ...someone("Marcus Bell"), reason: "Third insult" }],
      hidden: [someone("Hugo Martins")],
    };
    openAdmin("/admin/moderation/restricted");
    await screen.findByText("Marcus Bell");
    return backend;
  };

  it("lets someone comment again only after asking", async () => {
    const backend = await open();
    expect(screen.getByText("Third insult")).toBeDefined();

    await userEvent.click(
      screen.getByRole("button", { name: "Let Marcus Bell comment again" }),
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Let Marcus comment again?");
    expect(backend.sent).toEqual([]);

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Let Comment Again" }),
    );
    await waitFor(() => expectNone(screen.queryByText("Marcus Bell")));
    expect(backend.sent[0].path).toBe("/people/Marcus/allow");
    expectFocus(
      screen.getByRole("button", { name: "Show Hugo Martins again" }),
    );
    expect(
      screen.getByText("Marcus can comment again.").closest("output"),
    ).toBeDefined();
  });

  it("says when nobody is left", async () => {
    await open();
    for (const name of [
      "Let Marcus Bell comment again",
      "Show Hugo Martins again",
    ]) {
      await userEvent.click(screen.getByRole("button", { name }));
      const [confirm] = within(screen.getByRole("dialog")).getAllByRole(
        "button",
      );
      await userEvent.click(confirm);
      await waitFor(() => expectNone(screen.queryByRole("dialog")));
    }
    expectFocus(
      screen.getByRole("heading", { name: "Nobody is stopped or hidden" }),
    );
  });

  it("keeps the question open when it is not saved", async () => {
    const backend = await open();
    backend.fails = ["/people/"];
    await userEvent.click(
      screen.getByRole("button", { name: "Show Hugo Martins again" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Show Again" }));

    expect(
      await screen.findByText(
        "This wasn’t saved, and nothing changed. Try again.",
      ),
    ).toBeDefined();
    expect(screen.getByRole("dialog")).toBeDefined();
  });
});
