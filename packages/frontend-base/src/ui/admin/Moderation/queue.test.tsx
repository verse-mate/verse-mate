import { describe, expect, it, spyOn } from "bun:test";
import {
  act,
  apiAnswers,
  expectFocus,
  expectNone,
  screen,
  userEvent,
  waitFor,
  within,
} from "../../../test/dom";

const {
  aBackend,
  aReported,
  anItem,
  decidedBy,
  holding,
  minutesAgo,
  named,
  openAdmin,
} = await import("./moderation.test-helpers");

const { authFetch } = await import("backend-api");

const sessionEnds = () =>
  act(async () => {
    apiAnswers(() => Response.json({ code: "UNAUTHORIZED" }, { status: 401 }));
    await authFetch("/admin/topics");
  });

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
    const release = holding(backend, "/items");
    const again = screen.getByRole("button", { name: "Try Again" });
    await userEvent.click(again);
    expectFocus(again);
    await release();
    await queueLoaded();
    expect(rows()).toHaveLength(1);
    await waitFor(() =>
      expectFocus(screen.getByRole("button", { name: /Marcus Bell/ })),
    );
  });

  it("stops saying that nothing waits when the session ends elsewhere", async () => {
    aBackend();
    openAdmin("/admin/moderation");
    await screen.findByRole("heading", { name: "Nothing is waiting" });

    await sessionEnds();

    await screen.findByRole("heading", { name: "Couldn’t load the queue" });
    expectNone(screen.queryByText("Nothing is waiting"));
  });

  it("shows beside an item that could not be loaded, which can be tried again", async () => {
    const item = marcus();
    const backend = aBackend(item, dana());
    backend.fails = [`/items/${item.id}`];
    openAdmin(`/admin/moderation/${item.id}`);

    await screen.findByRole("heading", { name: "Couldn’t load this item" });
    await queueLoaded();

    backend.fails = [];
    const release = holding(backend, `/items/${item.id}`);
    const again = screen.getByRole("button", { name: "Try Again" });
    await userEvent.click(again);
    expectFocus(again);
    await release();
    const heading = await screen.findByRole("heading", {
      name: "Reported comment by Marcus",
    });
    await waitFor(() => expectFocus(heading));
  });

  it("keeps the focus on a tab chosen while an item is open, and shows the item's own list on the way back", async () => {
    const item = marcus();
    aBackend(item, dana(), anItem({ decisions: [decidedBy("Sam", "keep")] }));
    const admin = openAdmin("/admin/moderation");
    await userEvent.click(
      within(await queueLoaded()).getByRole("button", { name: /Marcus/ }),
    );
    await screen.findByRole("article");

    const decided = screen.getByRole("link", { name: "Decided" });
    decided.focus();
    await admin.go("/admin/moderation/decided");
    await screen.findByRole("list", { name: "Decided" });
    expectFocus(decided);

    await admin.go(`/admin/moderation/${item.id}`);
    await screen.findByRole("article");
    expect(await queueLoaded()).toBeDefined();
    expect(
      screen
        .getByRole("link", { name: /^Waiting/ })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it.each([
    ["the tab that was chosen, in the same list", "/admin/moderation", true],
    ["nowhere, in another list", "/admin/moderation/decided", false],
  ])("leaves the focus on %s", async (_where, address, onTab) => {
    aBackend(
      marcus(),
      dana(),
      anItem({ decisions: [decidedBy("Sam", "keep")] }),
    );
    const admin = openAdmin("/admin/moderation");
    await userEvent.click(
      within(await queueLoaded()).getByRole("button", { name: /Marcus/ }),
    );
    await screen.findByRole("article");
    const tab = screen.getByRole("link", { name: /^Waiting/ });
    if (onTab) tab.focus();

    await admin.go(address);

    await screen.findByRole("list", { name: onTab ? "Waiting" : "Decided" });
    await waitFor(() => expectNone(screen.queryByRole("article")));
    expectFocus(onTab ? tab : document.body);
  });

  it("puts the focus back on the row of the item that was closed", async () => {
    const item = marcus();
    aBackend(dana(), item);
    const admin = openAdmin("/admin/moderation");
    await userEvent.click(
      within(await queueLoaded()).getByRole("button", { name: /Marcus/ }),
    );
    await screen.findByRole("article");

    await admin.go("/admin/moderation");

    await waitFor(() =>
      expectFocus(screen.getByRole("button", { name: /Marcus/ })),
    );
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
  it("is asked for every minute", async () => {
    const every = spyOn(globalThis, "setInterval");
    const backend = aBackend(anItem());
    openAdmin("/admin/feature-flags");
    await moderationLink("Moderation, 1 waiting");
    const minutely = every.mock.calls
      .filter(([, pause]) => pause === 60_000)
      .map(([ask]) => ask as () => void);
    every.mockRestore();

    backend.items = [anItem(), ...backend.items];
    await act(async () => minutely[minutely.length - 1]());

    await moderationLink("Moderation, 2 waiting");
  });

  it("warns once the session has ended", async () => {
    aBackend();
    openAdmin("/admin/feature-flags");
    await moderationLink("Moderation");

    await sessionEnds();

    await moderationLink("Moderation, could not check what waits");
  });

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

  const threeDecided = () =>
    aBackend(
      ...["Ana Ribeiro", "Bruno Alves", "Clara Dias"].map((name) =>
        anItem({
          ...named(name),
          decisions: [decidedBy("Grace Lin", "keep_refused")],
        }),
      ),
    );

  it("does not give the number of the last search while it looks for another", async () => {
    const backend = threeDecided();
    openAdmin("/admin/moderation/decided");
    await screen.findByRole("list", { name: "Decided" });
    const field = screen.getByRole("searchbox");
    await userEvent.type(field, "a");
    await screen.findByText("3 decisions found");

    const release = holding(backend, "/decided");
    await userEvent.type(field, "na");
    await screen.findByText("Searching");
    expectNone(screen.queryByText("3 decisions found"));
    await release();

    await screen.findByText("1 decision found");
  });

  it("come in pages, and say when the next one did not load", async () => {
    const backend = threeDecided();
    backend.pageOfDecided = 2;
    openAdmin("/admin/moderation/decided");
    await screen.findByRole("list", { name: "Decided" });
    expect(rows("Decided")).toHaveLength(2);

    backend.fails = ["/decided"];
    const older = screen.getByRole("button", { name: "Show Older Decisions" });
    await userEvent.click(older);
    const failed = await screen.findByText("Could not load older decisions.");
    expect(failed.closest("[role=alert]")).not.toBeNull();
    expectFocus(older);

    backend.fails = [];
    await userEvent.click(older);
    await waitFor(() => expect(rows("Decided")).toHaveLength(3));
    expectFocus(screen.getByRole("button", { name: /Clara Dias/ }));
    expectNone(screen.queryByRole("button", { name: "Show Older Decisions" }));
  });

  it("keep the focus while they are tried again", async () => {
    const backend = threeDecided();
    backend.fails = ["/decided"];
    openAdmin("/admin/moderation/decided");
    await screen.findByText("Could not load the decisions.");

    backend.fails = [];
    const release = holding(backend, "/decided");
    const again = screen.getByRole("button", { name: "Try Again" });
    await userEvent.click(again);
    expectFocus(again);
    await release();

    await waitFor(() =>
      expectFocus(screen.getByRole("button", { name: /Ana Ribeiro/ })),
    );
  });
});

describe("the restricted people", () => {
  const someone = (name: string) => ({
    person: { id: name.split(" ")[0], name, email: `${name[0]}@example.test` },
    by: "Grace Lin",
    at: minutesAgo(3),
    about_you: false,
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
    ).not.toBeNull();
  });

  it("leaves someone on the team who is on the list to a colleague", async () => {
    const backend = aBackend();
    backend.people = {
      stopped: [],
      hidden: [{ ...someone("Hugo Martins"), about_you: true }],
    };
    openAdmin("/admin/moderation/restricted");
    await screen.findByText("Hugo Martins");

    expect(
      screen.getByText("Someone else on the team decides about you."),
    ).toBeDefined();
    expectNone(
      screen.queryByRole("button", { name: "Show Hugo Martins again" }),
    );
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

  it("asks once, and cannot be left, while it is being saved", async () => {
    const backend = await open();
    const release = holding(backend, "/people/");
    await userEvent.click(
      screen.getByRole("button", { name: "Let Marcus Bell comment again" }),
    );
    const press = (name: string) =>
      userEvent.click(screen.getByRole("button", { name }));

    await press("Let Comment Again");
    await press("Let Comment Again");
    await press("Cancel");
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeDefined();
    await release();

    await waitFor(() => expectNone(screen.queryByRole("dialog")));
    expect(backend.sent).toHaveLength(1);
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
