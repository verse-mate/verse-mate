import { beforeEach, describe, expect, it } from "bun:test";
import {
  act,
  apiAnswers,
  expectFocus,
  newTab,
  render,
  screen,
  userEvent,
  waitFor,
  within,
} from "../../../test/dom";

const { useState } = await import("react");
const { api } = await import("backend-api");
const { QueryClient, QueryClientProvider } = await import(
  "@tanstack/react-query"
);
const { PathnameContext } = await import(
  "next/dist/shared/lib/hooks-client-context.shared-runtime"
);
const { AdminGuard } = await import("../../AdminGuard/AdminGuard");
const { AdminFrame } = await import("./AdminFrame");
const { Question } = await import("./Question");
const { SectionPage } = await import("./SectionPage");

const STAFF = {
  id: "staff",
  email: "sam.ortiz@example.test",
  firstName: "Sam",
  lastName: "Ortiz",
  is_admin: true,
};

const refused = () => Response.json({ code: "UNAUTHORIZED" }, { status: 401 });

function Description() {
  const [text, setText] = useState("");
  const [asking, setAsking] = useState(false);
  const save = () => (api.admin as any).features.flag.put({ text });
  return (
    <>
      <input
        aria-label="Description"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <button type="button" onClick={save}>
        Save Description
      </button>
      <button type="button" onClick={() => setAsking(true)}>
        Clear Description
      </button>
      {asking ? (
        <Question
          title="Clear it?"
          onClose={() => setAsking(false)}
          answers={null}
        >
          <p>It can’t be undone.</p>
        </Question>
      ) : null}
    </>
  );
}

let client: InstanceType<typeof QueryClient>;

function Admin({ address, title }: { address: string; title: string }) {
  return (
    <QueryClientProvider client={client}>
      <PathnameContext.Provider value={address.split("?")[0]}>
        <AdminGuard>
          <AdminFrame>
            <SectionPage key={title} title={title}>
              <Description />
            </SectionPage>
          </AdminFrame>
        </AdminGuard>
      </PathnameContext.Provider>
    </QueryClientProvider>
  );
}

let sessionAnswer: () => Response;
let answer: () => Response;

async function openAdmin(address: string, title: string) {
  const tab = newTab();
  tab.open(address);
  document.cookie = "accessToken=a-session; path=/";
  const page = render(<Admin address={address} title={title} />);
  await screen.findByRole("heading", { level: 1, name: title });
  return {
    tab,
    moveTo: (next: string, nextTitle: string) =>
      page.rerender(<Admin address={next} title={nextTitle} />),
  };
}

const list = () => screen.getByRole("navigation", { name: "Admin sections" });
const current = () =>
  within(list())
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);

beforeEach(() => {
  client = new QueryClient();
  sessionAnswer = () => Response.json(STAFF);
  answer = refused;
  apiAnswers((path) => {
    if (path === "/auth/session") return sessionAnswer();
    if (path === "/admin/moderation/count")
      return Response.json({ waiting: 0, urgent: 0 });
    return answer();
  });
});

describe("the list of sections", () => {
  it("marks the section that is open, and the one an inner page belongs to", async () => {
    const { moveTo } = await openAdmin("/admin/topics", "Topics");
    expect(current()).toEqual(["Topics"]);

    moveTo("/admin/users/someone", "Someone");
    expect(current()).toEqual(["Users"]);
  });

  it("leads to every section, and back to VerseMate", async () => {
    await openAdmin("/admin/users", "Users");

    expect(
      within(list())
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "/admin/moderation",
      "/admin/users",
      "/admin/explanations",
      "/admin/topics",
      "/admin/daily-verses",
      "/admin/auto-highlights",
      "/admin/audio",
      "/admin/prompts",
      "/admin/playground",
      "/admin/batches",
      "/admin/regeneration",
      "/admin/notifications",
      "/admin/feature-flags",
    ]);
    within(within(list()).getByRole("list", { name: "Readers" })).getByRole(
      "link",
      { name: "Users" },
    );
    expect(screen.getByText("Sam Ortiz")).toBeDefined();
    expect(
      screen
        .getByRole("link", { name: "Back to VerseMate" })
        .getAttribute("href"),
    ).toBe("https://app.versemate.org");
  });

  it("puts the focus on the title of the section that was chosen, not on the first one opened", async () => {
    const { moveTo } = await openAdmin("/admin/users", "Users");
    expectFocus(document.body);

    moveTo("/admin/topics", "Topics");

    expectFocus(screen.getByRole("heading", { level: 1, name: "Topics" }));
  });
});

describe("the list on a phone", () => {
  const openList = async () => {
    await userEvent.click(
      screen.getByRole("button", { name: "Admin sections" }),
    );
    return screen.findByRole("dialog", { name: "Admin sections" });
  };
  const closed = () =>
    waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  it("closes when a section is chosen", async () => {
    await openAdmin("/admin/users", "Users");
    const phoneList = await openList();
    const topics = within(phoneList).getByRole("link", { name: "Topics" });
    topics.addEventListener("click", (event) => event.preventDefault());

    await userEvent.click(topics);

    await closed();
  });

  it.each([
    [
      "Close",
      () =>
        userEvent.click(screen.getByRole("button", { name: "Close the menu" })),
    ],
    ["Escape", () => userEvent.keyboard("{Escape}")],
  ])("closes with %s and gives the focus back", async (_, close) => {
    await openAdmin("/admin/users", "Users");
    await openList();

    await close();

    await closed();
    expectFocus(screen.getByRole("button", { name: "Admin sections" }));
  });
});

describe("a session that has ended", () => {
  it("is said once, with the page and what was typed still there", async () => {
    const { tab } = await openAdmin(
      "/admin/feature-flags?at=2",
      "Feature Flags",
    );
    await userEvent.type(
      screen.getByRole("textbox", { name: "Description" }),
      "A new description",
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Save Description" }),
    );
    await act(() => (api.admin as any).features.get());

    const messages = await screen.findAllByText(/Your session has ended/);
    expect(messages).toHaveLength(1);
    expect(messages[0].closest('[role="alert"]')).not.toBeNull();
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveProperty(
      "value",
      "A new description",
    );
    expect(tab.leftFor()).toBeNull();
    expect(
      screen.getByRole("link", { name: "Sign In" }).getAttribute("href"),
    ).toBe("/login?next=%2Fadmin%2Ffeature-flags%3Fat%3D2");
  });

  it("is said when only the page itself asked for something, without moving the focus", async () => {
    const { tab } = await openAdmin("/admin/feature-flags", "Feature Flags");
    const field = screen.getByRole("textbox", { name: "Description" });
    field.focus();

    await act(() => (api.admin as any).features.get());

    await screen.findByText(/Your session has ended/);
    expectFocus(field);
    expect(tab.leftFor()).toBeNull();
  });
});

describe("a session that has ended, later", () => {
  const ended = () => screen.queryByText(/Your session has ended/);
  const ask = () => act(() => (api.admin as any).features.get());

  it("is no longer said once someone signs in from another tab", async () => {
    await openAdmin("/admin/feature-flags", "Feature Flags");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Description" }),
      "A new description",
    );
    await ask();
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(ended()).not.toBeNull();

    document.cookie = "accessToken=a-new-session; path=/";
    act(() => void window.dispatchEvent(new Event("focus")));

    expect(ended()).toBeNull();
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveProperty(
      "value",
      "A new description",
    );
  });

  it("is said inside a question too, where the page can’t be reached", async () => {
    await openAdmin("/admin/feature-flags", "Feature Flags");
    await userEvent.click(
      screen.getByRole("button", { name: "Clear Description" }),
    );
    await ask();

    within(screen.getByRole("dialog")).getByRole("link", { name: "Sign In" });
  });

  it("is not said while the session can still be renewed", async () => {
    const { tab } = await openAdmin("/admin/feature-flags", "Feature Flags");
    document.cookie = "refreshToken=still-good; path=/";
    apiAnswers((path, init) => {
      if (path === "/auth/refresh")
        return Response.json({ accessToken: "a-renewed-session" });
      const { Authorization } = init?.headers as Record<string, string>;
      return Authorization === "Bearer a-renewed-session"
        ? Response.json([])
        : refused();
    });

    await ask();

    expect(ended()).toBeNull();
    expect(tab.leftFor()).toBeNull();
  });

  it("leads out of a page that has no place to say it", async () => {
    const tab = newTab();
    tab.open("/topic/event/the-flood");

    await (api.admin as any).features.get();

    expect(tab.leftFor()).toBe("/logout");
  });
});

describe("staff access that was taken away", () => {
  const noStaff = (message: string) => () =>
    Response.json({ name: "Error", message }, { status: 403 });

  it("takes the section away and leads to signing in with another account", async () => {
    await openAdmin("/admin/topics", "Topics");
    answer = noStaff("Admin access required");

    await userEvent.click(
      screen.getByRole("button", { name: "Save Description" }),
    );

    await screen.findByRole("heading", { name: "Staff access is required" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Sign In" }).getAttribute("href"),
    ).toBe("/login?next=%2Fadmin%2Ftopics");
    expectFocus(document.getElementById("main") as HTMLElement);
  });

  it("is not taken for a change the API refuses to staff", async () => {
    await openAdmin("/admin/prompts", "Prompts");
    answer = noStaff("This is a default prompt and cannot be edited");

    await act(() => (api.admin as any).prompts.get());

    screen.getByRole("heading", { name: "Prompts" });
    screen.getByRole("textbox", { name: "Description" });
  });
});

describe("the way past the list", () => {
  it("is the first thing the keyboard reaches, and leads to the page", async () => {
    await openAdmin("/admin/topics", "Topics");

    await userEvent.tab();

    const skip = screen.getByRole("link", { name: "Skip to the page" });
    expectFocus(skip);
    expect(document.querySelector(skip.getAttribute("href") as string)).toBe(
      screen.getByRole("main"),
    );
  });
});

describe("the admin's guard", () => {
  it("shows nothing to an account that is not staff, and sends it to sign in", async () => {
    sessionAnswer = () => Response.json({ ...STAFF, is_admin: false });
    const tab = newTab();
    tab.open("/admin/topics");
    document.cookie = "accessToken=a-reader; path=/";
    render(<Admin address="/admin/topics" title="Topics" />);

    await waitFor(() =>
      expect(tab.leftFor()).toBe("/login?next=%2Fadmin%2Ftopics"),
    );
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("sends a session that cannot be read to sign in, and back to the same address", async () => {
    sessionAnswer = refused;
    const tab = newTab();
    tab.open("/admin/topics?category=2");
    document.cookie = "accessToken=an-old-session; path=/";
    render(<Admin address="/admin/topics" title="Topics" />);

    await waitFor(() =>
      expect(tab.leftFor()).toBe(
        "/login?next=%2Fadmin%2Ftopics%3Fcategory%3D2",
      ),
    );
    expect(tab.wentThrough()).not.toContain("/logout");
    expect(screen.queryByRole("navigation")).toBeNull();
  });
});
