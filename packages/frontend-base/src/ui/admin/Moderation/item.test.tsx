import { describe, expect, it, spyOn } from "bun:test";
import {
  expectFocus,
  expectNone,
  screen,
  userEvent,
  waitFor,
  within,
} from "../../../test/dom";
import type { Item } from "./moderationApi";

const {
  aBackend,
  aReported,
  anItem,
  decidedBy,
  holding,
  minutesAgo,
  minutesPass,
  named,
  openAdmin,
} = await import("./moderation.test-helpers");

const PHONE = 390;

const open = async (item: Item, ...others: Item[]) => {
  const backend = aBackend(item, ...others);
  const admin = openAdmin(`/admin/moderation/${item.id}`);
  const page = await screen.findByRole("article");
  return { backend, admin, page };
};

const button = (name: string) => screen.getByRole("button", { name });
const choose = (name: string) => userEvent.click(button(name));
const inDialog = () => within(screen.getByRole("dialog"));
const confirm = (name: string) =>
  userEvent.click(inDialog().getByRole("button", { name }));
const closed = () => waitFor(() => expectNone(screen.queryByRole("dialog")));
const choicesOf = (page: HTMLElement) =>
  [...page.querySelectorAll("[data-choice] > span:first-child")].map(
    (label) => label.textContent,
  );

const inDanger = (changes: Partial<Item> = {}) =>
  anItem({
    ...named("Dana Whitfield"),
    kind: "help",
    rule: null,
    urgent: true,
    asks_wrote: true,
    can_stop: false,
    language: "pt",
    body: "Não aguento mais",
    choices: ["answered"],
    ...changes,
  });

const aMinor = () =>
  anItem({
    ...named("Kevin Doyle"),
    rule: "minors",
    covered: true,
    urgent: true,
    body: "COVERED WORDS",
  });

const aReportedPerson = (changes: Partial<Item> = {}) =>
  aReported({
    ...named("Teo Lima"),
    kind: "reported_person",
    covered: true,
    body: null,
    sent_at: null,
    reports: [{ reason: "picture", note: null, at: minutesAgo(5) }],
    choices: ["hide", "no_action"],
    ...changes,
  });

const hiddenBy = (item: Item, from_this_item: boolean): Item["person"] =>
  item.person && {
    ...item.person,
    hidden: { by: "Grace Lin", at: minutesAgo(60), from_this_item },
  };

const worriedAbout = (changes: Partial<Item> = {}) =>
  aReported({
    ...named("Ana Ribeiro"),
    urgent: true,
    asks_wrote: true,
    can_stop: false,
    reports: [{ reason: "worried", note: "Please call", at: minutesAgo(9) }],
    ...changes,
  });

describe("an item", () => {
  it("shows a reported comment with what came before it and why", async () => {
    const { page } = await open(
      aReported({
        ...named("Marcus Bell"),
        body: "The reported words",
        before: ["one", "two", "three", "four"].map((body) => ({
          name: "Ana Ribeiro",
          body,
        })),
        reports: [
          { reason: "hatred", note: "Read the whole thing", at: minutesAgo(9) },
          { reason: "insult", note: null, at: minutesAgo(5) },
        ],
        reporters: 2,
        earlier: [
          {
            what: "remove",
            by: "Grace Lin",
            at: "2026-12-03T10:00:00.000Z",
            wrote: null,
            stopped: false,
            this_comment: false,
          },
          {
            what: "keep",
            by: "Grace Lin",
            at: "2026-12-02T09:00:00.000Z",
            wrote: null,
            stopped: false,
            this_comment: true,
          },
        ],
      }),
    );

    expect(page.querySelector("blockquote")?.textContent).toBe(
      "The reported words",
    );
    for (const text of [
      "Reported by 2 people",
      "Hatred",
      "Insult or bullying",
      "The others still see it.",
      "Comment removed, December 3 at 10:00 AM, by Grace Lin",
      "Decided before",
      "Kept, December 2 at 9:00 AM, by Grace Lin",
    ])
      expect(within(page).getByText(text)).toBeDefined();
    expect(page.textContent).toContain("“Read the whole thing”");

    const before = within(page).getByRole("list", {
      name: "The comments before it",
    });
    expect(within(before).getAllByRole("listitem")).toHaveLength(2);
    await choose("Show 2 earlier comments");
    const all = within(before).getAllByRole("listitem");
    expect(all).toHaveLength(4);
    expectFocus(all[0]);
  });

  it("counts people, not reports", async () => {
    const { page } = await open(
      aReportedPerson({
        reporters: 1,
        reports: [
          { reason: "name", note: null, at: minutesAgo(9) },
          { reason: "picture", note: null, at: minutesAgo(5) },
        ],
      }),
    );

    expect(within(page).getByText("Reported by 1 person")).toBeDefined();
  });

  it("leaves an item about the reader of it to someone else", async () => {
    const { page } = await open(
      worriedAbout({ about_you: true, choices: [], can_stop: false }),
    );

    expect(
      within(page).getByText(
        "This item is about you. Someone else on the team decides it.",
      ),
    ).toBeDefined();
    expect(choicesOf(page)).toEqual([]);
    expectNone(within(page).queryByRole("link", { name: /^Write to/ }));
  });

  it("names the tab after the kind of item, and leaves another page's name alone", async () => {
    document.title = "Moderation · VerseMate Admin";
    const { admin } = await open(aReported(named("Marcus Bell")));
    expect(document.title).toBe(
      "Reported comment · Moderation · VerseMate Admin",
    );

    await admin.go("/admin/moderation");
    expect(document.title).toBe("Moderation · VerseMate Admin");

    const second = await open(aReported());
    document.title = "Feature Flags · VerseMate Admin";
    await second.admin.go("/admin/feature-flags");
    expect(document.title).toBe("Feature Flags · VerseMate Admin");
  });

  it("holds Publish until the covered words were shown", async () => {
    const { page } = await open(aMinor());
    expect(document.body.innerHTML).not.toContain("COVERED WORDS");
    const publish = button("Publish");
    expect(publish.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.getElementById(publish.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("Show the comment before choosing Publish.");
    await userEvent.click(publish);
    expectNone(screen.queryByRole("dialog"));

    await choose("Show the Comment");

    expect(document.activeElement?.textContent).toBe("COVERED WORDS");
    expect(button("Publish").getAttribute("aria-disabled")).toBeNull();
    expect(choicesOf(page)).toEqual(["Keep Refused", "Publish"]);
  });

  it("holds No Action until the covered picture was shown", async () => {
    await open(aReportedPerson());
    screen.getByRole("heading", { name: "Teo’s picture was reported" });
    expectNone(document.querySelector("article img"));
    expect(button("No Action").getAttribute("aria-disabled")).toBe("true");
    expect(
      button("Hide Name and Picture").getAttribute("aria-disabled"),
    ).toBeNull();

    await choose("Show the Picture");

    expectFocus(screen.getByRole("img", { name: "Teo’s picture" }));
    expect(button("No Action").getAttribute("aria-disabled")).toBeNull();
    await choose("Hide Name and Picture");
    expect(screen.getByRole("dialog").textContent).toContain("Their picture");
  });

  it("writes to someone in danger in the language of the comment", async () => {
    const { page } = await open(inDanger());
    expect(page.querySelector("blockquote")?.getAttribute("lang")).toBe("pt");
    const address = screen
      .getByRole("link", { name: /^Write to Dana/ })
      .getAttribute("href") as string;
    const [to, query] = address.split("?");
    const mail = new URLSearchParams(query);
    expect(to).toBe("mailto:dana.whitfield@example.test");
    expect(mail.get("subject")).toBe("Da equipe do VerseMate");
    expect(mail.get("body")).toStartWith("Olá, Dana,\r\n");

    const written = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await choose("Copy Address");
    expect(written).toHaveBeenLastCalledWith("dana.whitfield@example.test");
    await screen.findByText("Dana’s address is copied.", {
      selector: "output *",
    });
    await choose("Copy Message");
    expect(written.mock.lastCall?.[0]).toStartWith("Olá, Dana,");
    expect(choicesOf(page)).toEqual(["I Wrote to Dana", "Nobody Wrote"]);
  });

  it("says again that something was copied when it is copied again", async () => {
    await open(inDanger());
    spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const told = () =>
      screen.findByText("Dana’s address is copied.", { selector: "output *" });

    await choose("Copy Address");
    const once = await told();
    await choose("Copy Address");

    await waitFor(() => expect(once.isConnected).toBe(false));
    expect((await told()).isConnected).toBe(true);
  });

  it.each([["it"], [null]])(
    "writes in English when the comment is in a language without a text: %p",
    async (language) => {
      await open(inDanger({ language }));
      const address = screen
        .getByRole("link", { name: /^Write to Dana/ })
        .getAttribute("href") as string;

      expect(new URLSearchParams(address.split("?")[1]).get("subject")).toBe(
        "From the VerseMate team",
      );
    },
  );

  it("says what happened to the comment and offers no Publish", async () => {
    for (const [changes, told] of [
      [
        { comment_gone_at: minutesAgo(3) },
        /^Priya deleted the comment today at .*, so it can’t be published\.$/,
      ],
      [
        { writer_left: true },
        "Priya is no longer in that conversation, so it can’t be published.",
      ],
    ] as const) {
      const { page } = await open(
        anItem({ ...changes, choices: ["keep_refused"] }),
      );
      expect(within(page).getByText(told)).toBeDefined();
      expect(choicesOf(page)).toEqual(["Keep Refused"]);
    }
  });

  it("says that another comment was published since", async () => {
    const { page } = await open(anItem({ published_since: minutesAgo(2) }));
    expect(page.textContent).toContain(
      "Priya wrote another comment in the same conversation today at",
    );
  });

  it("does not offer to stop someone twice, and says who did it", async () => {
    const person = {
      ...(named("Owen Pratt").person as NonNullable<Item["person"]>),
      stopped: { by: "Grace Lin", at: "2026-12-10T10:00:00.000Z" },
    };
    const { page } = await open(anItem({ person, can_stop: false }));
    expect(page.textContent).toContain(
      "Can’t comment since December 10, stopped by Grace",
    );
    await choose("Keep Refused");
    expectNone(inDialog().queryByRole("switch"));
    expect(inDialog().getByText("Owen still can’t comment.")).toBeDefined();
  });

  it("has no name, words or choices once erased", async () => {
    const { page } = await open(
      anItem({
        person: null,
        body: null,
        erased_at: minutesAgo(5),
        decisions: [decidedBy("Grace Lin", "keep_refused")],
        choices: [],
      }),
    );
    expectNone(page.querySelector("blockquote"));
    expectNone(within(page).queryByRole("button"));
    expectNone(within(page).queryByText("Who"));
    expect(page.textContent).toContain("This item can’t be decided again.");
  });

  it("says that an item is gone, with a way back", async () => {
    aBackend(anItem());
    const admin = openAdmin(
      "/admin/moderation/99999999-9999-4999-8999-999999999999",
    );
    await screen.findByRole("heading", { name: "This item no longer exists" });
    await choose("Back to the Queue");
    expect(admin.address()).toBe("/admin/moderation");
  });

  it("reads a comment that is only a date as words", async () => {
    const { page } = await open(anItem({ body: "1/2/2026" }));
    expect(page.querySelector("blockquote")?.textContent).toBe("1/2/2026");
  });
});

describe("deciding", () => {
  it("asks first, with the words and what happens, then opens the next", async () => {
    const priya = anItem({ body: "Kill the lights, please" });
    const later = anItem(named("Bruno Alves"));
    const { backend, admin } = await open(priya, later);

    await choose("Publish");
    const dialog = screen.getByRole("dialog", {
      name: "Publish Priya’s comment?",
    });
    expectFocus(
      inDialog().getByRole("heading", { name: "Publish Priya’s comment?" }),
    );
    expect(dialog.textContent).toContain("Kill the lights, please");
    expect(dialog.textContent).toContain("dated now");
    expectNone(inDialog().queryByRole("switch"));
    expect(backend.sent).toEqual([]);

    await confirm("Publish");
    await closed();

    expect(backend.sent[0]).toEqual({
      path: `/items/${priya.id}/decisions`,
      body: { state: "as-first-seen", decision: "publish" },
    });
    expect(admin.address()).toBe(`/admin/moderation/${later.id}`);
    const heading = await screen.findByRole("heading", {
      name: "Refused comment by Bruno",
    });
    await waitFor(() => expectFocus(heading));
    expect(
      screen.getByText("Published. Priya’s comment is in the conversation.", {
        selector: "output *",
      }),
    ).toBeDefined();
  });

  it("opens an urgent one that waits above, even one that just arrived", async () => {
    const ordinary = anItem();
    const { backend, admin } = await open(ordinary, anItem());
    const urgent = inDanger();
    backend.items = [urgent, ...backend.items];

    await choose("Keep Refused");
    await confirm("Keep Refused");
    await closed();

    expect(admin.address()).toBe(`/admin/moderation/${urgent.id}`);
  });

  it("opens the one after it in the queue, and the first after the last", async () => {
    const [first, middle, last] = [anItem(), anItem(), anItem()];
    const backend = aBackend(first, middle, last);
    const admin = openAdmin(`/admin/moderation/${middle.id}`);
    await screen.findByRole("article");
    const decide = async () => {
      await choose("Keep Refused");
      await confirm("Keep Refused");
      await closed();
    };

    await decide();
    expect(admin.address()).toBe(`/admin/moderation/${last.id}`);

    await screen.findByRole("article");
    await decide();
    expect(admin.address()).toBe(`/admin/moderation/${first.id}`);
    expect(backend.sent).toHaveLength(2);
  });

  it("hides a name and picture, together with a stop", async () => {
    const { backend, page } = await open(
      aReportedPerson({ covered: false }),
      anItem(),
    );
    expect(page.textContent).toContain("Nothing has changed for anyone.");
    await choose("Hide Name and Picture");
    expect(screen.getByRole("dialog").textContent).toContain(
      "Other readers see “VerseMate reader” and no picture, also after Teo signs in again.",
    );
    await userEvent.click(inDialog().getByRole("switch"));
    await userEvent.type(
      inDialog().getByRole("textbox", { name: "Reason, for the team" }),
      "Third report",
    );
    await confirm("Hide Name and Picture and Stop");
    await closed();

    expect(backend.sent[0].body).toMatchObject({
      decision: "hide",
      stop_reason: "Third report",
    });
    expect(
      screen.getByText(
        "Teo’s name and picture are hidden. Teo can’t comment any more.",
        { selector: "output *" },
      ),
    ).toBeDefined();
  });

  it.each([
    [
      "nothing was hidden",
      null,
      "The item closes and nothing changes for anyone. Teo is not told.",
      "Closed. Nothing changed for Teo.",
    ],
    [
      "this item hid the name",
      true,
      "Other readers see Teo’s name and picture again.",
      "Teo’s name and picture are back.",
    ],
    [
      "another item hid the name",
      false,
      "The item closes. Teo’s name and picture stay hidden, because of an earlier decision.",
      "Closed. Teo’s name and picture stay hidden.",
    ],
  ])(
    "says what No Action does when %s",
    async (_name, fromThisItem, effect, done) => {
      const item = aReportedPerson({ covered: false });
      if (fromThisItem !== null) item.person = hiddenBy(item, fromThisItem);
      await open(item);

      await choose("No Action");
      expect(screen.getByRole("dialog").textContent).toContain(effect);
      await confirm("No Action");
      await closed();

      expect(screen.getByText(done, { selector: "output *" })).toBeDefined();
    },
  );

  it("says that nothing waits after the last one", async () => {
    const { admin } = await open(anItem());
    await choose("Keep Refused");
    await confirm("Keep Refused");
    await closed();

    expect(admin.address()).toBe("/admin/moderation");
    const nothing = await screen.findByRole("heading", {
      name: "Nothing is waiting",
    });
    await waitFor(() => expectFocus(nothing));
  });

  it("goes back to the queue on a phone, to the row that took its place", async () => {
    const [first, second, third] = [
      anItem(named("Ana Ribeiro")),
      anItem(named("Bruno Alves")),
      anItem(named("Clara Dias")),
    ];
    aBackend(first, second, third);
    const admin = openAdmin("/admin/moderation", PHONE);
    await userEvent.click(await screen.findByText("Bruno Alves"));
    await screen.findByRole("article");
    expectNone(screen.queryByRole("list", { name: "Waiting" }));
    expect(
      screen.getByRole("heading", { name: "Moderation, 3 waiting" }),
    ).toBeDefined();

    await choose("Keep Refused");
    await confirm("Keep Refused");
    await closed();

    expect(admin.address()).toBe("/admin/moderation");
    const list = await screen.findByRole("list", { name: "Waiting" });
    const left = within(list).getAllByRole("button");
    expect(left).toHaveLength(2);
    await waitFor(() => expectFocus(left[1]));
    expect(screen.getByText("Bruno’s comment stays refused.")).toBeDefined();
  });

  it("does not accept a decision without saying whether someone wrote", async () => {
    const { backend } = await open(worriedAbout());
    await choose("Keep");
    await confirm("Keep");

    const question = inDialog().getByRole("group", {
      name: "Ana may be in danger. Did you write?",
    });
    expect(
      document.getElementById(question.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("Say whether you wrote to Ana.");
    expectFocus(inDialog().getByRole("radio", { name: "I wrote to Ana" }));
    expect(backend.sent).toEqual([]);

    await userEvent.click(
      inDialog().getByRole("radio", { name: "I wrote to Ana" }),
    );
    await confirm("Keep");
    await closed();
    expect(backend.sent[0].body).toMatchObject({
      decision: "keep",
      wrote: true,
    });
    expect(
      screen.getByText(/The others still see it\. You wrote to Ana\.$/),
    ).toBeDefined();
  });

  it("records that nobody wrote when help was offered", async () => {
    const { backend } = await open(inDanger());
    await choose("Nobody Wrote");
    expect(screen.getByRole("dialog").textContent).toContain(
      "Dana was due an email today.",
    );
    await confirm("Nobody Wrote");
    await closed();
    expect(backend.sent[0].body).toMatchObject({
      decision: "answered",
      wrote: false,
    });
  });

  it("stops a person only with a reason, and keeps it when it is not saved", async () => {
    const { backend } = await open(aReported(named("Marcus Bell")));
    await choose("Remove");
    await userEvent.click(
      inDialog().getByRole("switch", { name: "Stop Marcus from commenting" }),
    );
    await confirm("Remove and Stop");
    const reason = inDialog().getByRole("textbox", {
      name: "Reason, for the team",
    });
    expectFocus(reason);
    expect(screen.getByRole("dialog").textContent).toContain(
      "Write a reason to stop Marcus.",
    );
    expect(backend.sent).toEqual([]);

    await userEvent.type(reason, "Third insult");
    backend.fails = ["/items/"];
    await confirm("Remove and Stop");
    await waitFor(() =>
      expect(
        inDialog()
          .getAllByRole("alert")
          .map(({ textContent }) => textContent),
      ).toContain("This wasn’t saved, and nothing changed. Try again."),
    );
    expect((reason as HTMLTextAreaElement).value).toBe("Third insult");
    expectFocus(inDialog().getByRole("button", { name: "Remove and Stop" }));

    backend.fails = [];
    await confirm("Remove and Stop");
    await closed();
    expect(backend.sent[1].body).toMatchObject({
      decision: "remove",
      stop_reason: "Third insult",
    });
    expect(screen.getByText(/Marcus can’t comment any more\.$/)).toBeDefined();
  });

  it("offers to stop only with a decision against the person", async () => {
    await open(aReported());
    await choose("Keep");
    expectNone(inDialog().queryByRole("switch"));
    await confirm("Cancel");
    await closed();
    expectFocus(button("Keep"));

    await choose("Remove");
    expect(inDialog().getByRole("switch")).toBeDefined();
  });

  it("gives the reason in place of covered words", async () => {
    const { backend } = await open(aMinor(), anItem());
    await choose("Keep Refused");
    expect(screen.getByRole("dialog").textContent).toContain(
      "Sexual content involving a minor",
    );
    expect(document.body.innerHTML).not.toContain("COVERED WORDS");
    await confirm("Keep Refused");
    await closed();
    expect(backend.sent).toHaveLength(1);
    expect(document.body.innerHTML).not.toContain("COVERED WORDS");
  });
});

describe("an item that changes while it is open", () => {
  const grace = (item: Item, decision: Item["decisions"][number]["decision"]) =>
    Object.assign(item, {
      state: "decided",
      decisions: [decidedBy("Grace Lin", decision)],
    });

  it("says who decided it, in place of the choices, without moving", async () => {
    const item = aReported(named("Marcus Bell"));
    const { admin, page } = await open(item, anItem());
    const before = document.activeElement as Element;

    grace(item, "remove");
    await admin.aMinuteLater();

    const told = await within(page).findByText(
      "Grace removed this comment a minute ago.",
    );
    expect(told.closest("[role=status]")).not.toBeNull();
    expectFocus(before);
    expect(choicesOf(page)).toEqual([]);
    expect(button("Decide Again")).toBeDefined();
    expect(
      await screen.findByRole("link", { name: "Moderation, 1 waiting" }),
    ).toBeDefined();
  });

  it("goes on saying how long ago that was", async () => {
    const item = aReported(named("Marcus Bell"));
    const { admin, page } = await open(item);
    grace(item, "remove");
    await admin.aMinuteLater();
    await within(page).findByText("Grace removed this comment a minute ago.");

    minutesPass(3 * 60);
    await admin.aMinuteLater();

    expect(
      within(page).getByText("Grace removed this comment 3 hours ago."),
    ).toBeDefined();
  });

  it("is still read again when the number cannot be", async () => {
    const item = aReported(named("Marcus Bell"));
    const { admin, backend, page } = await open(item);
    backend.fails = ["/count"];
    grace(item, "remove");
    await admin.aMinuteLater();

    await within(page).findByText("Grace removed this comment a minute ago.");
  });

  it("stays open when it is decided again after a colleague", async () => {
    const item = aReported(named("Marcus Bell"));
    const { admin } = await open(item, anItem());
    grace(item, "remove");
    await admin.aMinuteLater();

    await screen.findByRole("button", { name: "Decide Again" });
    await choose("Decide Again");
    await choose("Keep");
    await confirm("Keep");
    await closed();

    expect(admin.address()).toBe(`/admin/moderation/${item.id}`);
    expectFocus(button("Decide Again"));
  });

  it("applies nothing when a colleague was faster", async () => {
    const item = aReported(named("Marcus Bell"));
    const { backend } = await open(item, anItem());
    await choose("Keep");
    backend.decides = (current) => ({
      applied: false,
      item: grace(current, "remove"),
    });
    await confirm("Keep");
    await closed();

    const told = screen.getByText("Grace removed this comment a minute ago.");
    expect(told.closest("[role=alert]")).not.toBeNull();
    expectFocus(told);
    expectNone(
      screen.queryByText(/The others still see it\.$/, {
        selector: "output *",
      }),
    );
    expect(
      await screen.findByRole("link", { name: "Moderation, 1 waiting" }),
    ).toBeDefined();
  });

  it("closes the question when someone is worried, and asks who wrote", async () => {
    const item = aReported(named("Ana Ribeiro"));
    const { admin, page } = await open(item);
    await choose("Keep");
    Object.assign(item, {
      ...worriedAbout({ person: item.person, id: item.id }),
      state: "worried",
    });
    await admin.aMinuteLater();
    await closed();

    const told = within(page).getByText(
      "Ana may be in danger. Say whether someone wrote before deciding.",
    );
    expectFocus(told);
    await choose("Keep");
    expect(
      inDialog().getByRole("group", {
        name: "Ana may be in danger. Did you write?",
      }),
    ).toBeDefined();
  });

  it("offers only Keep Refused once the writer deleted it", async () => {
    const item = anItem();
    const { admin, page } = await open(item);
    await choose("Publish");
    Object.assign(item, {
      state: "deleted",
      comment_gone_at: minutesAgo(1),
      choices: ["keep_refused"],
    });
    await admin.aMinuteLater();
    await closed();

    expect(
      within(page).getByText("Priya deleted the comment a minute ago."),
    ).toBeDefined();
    expect(choicesOf(page)).toEqual(["Keep Refused"]);
  });

  it("says that it is gone when its person deletes the account", async () => {
    const { backend } = await open(anItem());
    await choose("Keep Refused");
    backend.items = [];
    await confirm("Keep Refused");

    const gone = await screen.findByRole("heading", {
      name: "This item no longer exists",
    });
    await waitFor(() => expectFocus(gone));
    expectNone(screen.queryByRole("dialog"));
  });
});

describe("while a decision is being saved", () => {
  const leave = async () => {
    await userEvent.keyboard("{Escape}");
    await confirm("Cancel");
  };

  it("the question stays, and then the next item opens", async () => {
    const later = anItem();
    const { backend, admin } = await open(anItem(), later);
    const release = holding(backend, "/items/");
    await choose("Keep Refused");
    await confirm("Keep Refused");
    await confirm("Keep Refused");

    await leave();
    expect(screen.getByRole("dialog")).toBeDefined();
    await release();
    await closed();

    expect(admin.address()).toBe(`/admin/moderation/${later.id}`);
    expect(backend.sent).toHaveLength(1);
  });

  it("the question stays, and tells when it was not saved", async () => {
    const { backend } = await open(anItem());
    const release = holding(backend, "/items/");
    await choose("Keep Refused");
    await confirm("Keep Refused");

    await leave();
    backend.fails = ["/items/"];
    await release();

    expect(
      await inDialog().findByText(
        "This wasn’t saved, and nothing changed. Try again.",
      ),
    ).toBeDefined();
    await confirm("Cancel");
    await closed();
  });

  it("does not claim that nothing changed when the answer was lost", async () => {
    const { backend } = await open(anItem());
    backend.fails = ["/items/"];
    backend.failsWith = 502;
    await choose("Keep Refused");
    await confirm("Keep Refused");

    expect(
      await inDialog().findByText(
        "We couldn’t confirm that this was saved. Try again to find out.",
      ),
    ).toBeDefined();
  });

  it("a session that ends keeps the reason, with a way to sign in and come back", async () => {
    const item = aReported(named("Marcus Bell"));
    const { backend } = await open(item);
    await choose("Remove");
    await userEvent.click(inDialog().getByRole("switch"));
    const reason = inDialog().getByRole("textbox", {
      name: "Reason, for the team",
    });
    await userEvent.type(reason, "Third insult");
    backend.fails = ["/items/"];
    backend.failsWith = 401;
    await confirm("Remove and Stop");

    const back = await inDialog().findByRole("link", { name: "Sign In" });
    expect(decodeURIComponent(back.getAttribute("href") ?? "")).toContain(
      `/admin/moderation/${item.id}`,
    );
    expect((reason as HTMLTextAreaElement).value).toBe("Third insult");
  });
});

describe("deciding again", () => {
  it("tells that a published comment is removed when it is refused again", async () => {
    await open(
      anItem({
        seen_by_others: true,
        decisions: [decidedBy("Grace Lin", "publish")],
      }),
    );
    await choose("Decide Again");
    await choose("Keep Refused");
    await confirm("Keep Refused");
    await closed();

    expect(
      screen.getByText(
        "Priya’s comment is removed. Only Priya still sees it.",
        { selector: "output *" },
      ),
    ).toBeDefined();
  });

  it("keeps the item open with every decision, and says the stop stays", async () => {
    const person = {
      ...(named("Owen Pratt").person as NonNullable<Item["person"]>),
      stopped: { by: "Grace Lin", at: minutesAgo(60) },
    };
    const item = aReported({
      person,
      can_stop: false,
      seen_by_others: false,
      decisions: [
        decidedBy("Grace Lin", "remove", { stopped: true, at: minutesAgo(60) }),
      ],
    });
    const { admin, page } = await open(item);
    expect(
      screen
        .getByRole("link", { name: "Decided" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(choicesOf(page)).toEqual([]);

    await choose("Decide Again");
    expectFocus(button("Remove"));
    await choose("Leave It as It Is");
    expectFocus(button("Decide Again"));

    await choose("Decide Again");
    await choose("Keep");
    expect(screen.getByRole("dialog").textContent).toContain(
      "The comment comes back for everyone except the person who reported it.",
    );
    expect(screen.getByRole("dialog").textContent).toContain(
      "Owen still can’t comment.",
    );
    await confirm("Keep");
    await closed();

    expect(admin.address()).toBe(`/admin/moderation/${item.id}`);
    const made = within(page).getByRole("list", { name: "Decisions" });
    expect(
      within(made)
        .getAllByRole("listitem")
        .map((one) => one.firstChild?.textContent),
    ).toEqual(["Kept", "Removed, and stopped from commenting"]);
    expectFocus(button("Decide Again"));
  });
});
