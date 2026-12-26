import { describe, expect, it } from "bun:test";
import { apiAnswers, screen, userEvent, waitFor } from "../../../test/dom";
import { openSection } from "../frame/section.test-helpers";

const { Notifications } = await import("./Notifications");

const refused = (status: number) =>
  Response.json({ message: "deepLink must use the scheme" }, { status });

function aBackend() {
  const backend = {
    count: () => Response.json({ count: 1284 }),
    broadcast: async () => Response.json({ recipientCount: 1284, pruned: 0 }),
    sent: [] as unknown[],
  };
  apiAnswers((path, init) => {
    if (path === "/admin/notifications/recipient-count") return backend.count();
    if (path !== "/admin/notifications/broadcast") return undefined;
    backend.sent.push(JSON.parse(String(init?.body)));
    return backend.broadcast();
  });
  return backend;
}

const open = () => openSection("/admin/notifications", <Notifications />);

const field = (label: string | RegExp) =>
  screen.getByLabelText(label) as HTMLInputElement;
const word = () => field(/^Type SEND to confirm/);
const send = () => screen.getByRole("button", { name: "Send Broadcast" });
const isOff = () => send().getAttribute("aria-disabled") === "true";

const told = (role: "alert" | "status") =>
  screen
    .queryAllByRole(role)
    .map((region) => region.textContent)
    .filter(Boolean);

const write = async () => {
  await userEvent.type(field("Title"), "Read a plan");
  await userEvent.type(field("Body"), "With a friend");
  await userEvent.type(word(), "SEND");
};

describe("Notifications", () => {
  it("says how many devices it reaches, sends what was written and starts over", async () => {
    const backend = aBackend();
    open();
    await screen.findByText(
      "This goes to 1,284 devices as soon as you send it, and can’t be undone.",
    );
    field("Type SEND to confirm that this goes to all 1,284 devices");
    await write();
    await userEvent.type(field("Deep link (optional)"), "versemate:///plans");

    await userEvent.click(send());

    await waitFor(() =>
      expect(told("status")).toEqual(["Sent to 1,284 devices."]),
    );
    expect(backend.sent).toEqual([
      {
        title: "Read a plan",
        body: "With a friend",
        deepLink: "versemate:///plans",
      },
    ]);
    for (const one of ["Title", "Body", "Deep link (optional)"])
      expect(field(one).value).toBe("");
    expect(word().value).toBe("");
  });

  it("sends only with a title, a body and the word", async () => {
    const backend = aBackend();
    open();
    await screen.findByText(/^This goes to/);
    await write();
    expect(isOff()).toBe(false);

    for (const label of ["Title", "Body", /^Type SEND/]) {
      const written = field(label).value;
      await userEvent.clear(field(label));
      await userEvent.type(field(label), "   ");
      expect(isOff()).toBe(true);
      await userEvent.click(send());
      await userEvent.clear(field(label));
      await userEvent.type(field(label), written);
    }
    expect(backend.sent).toEqual([]);
    expect(isOff()).toBe(false);
  });

  it("does not send while the number of devices is unknown", async () => {
    const backend = aBackend();
    const { count } = backend;
    backend.count = () => refused(500);
    open();
    await screen.findByText("Could not load the number of devices.");
    expect(screen.queryByText(/\b0\b/)).toBeNull();
    await write();
    expect(isOff()).toBe(true);
    await userEvent.type(word(), "{Enter}");
    expect(backend.sent).toEqual([]);

    backend.count = count;
    await userEvent.click(screen.getByRole("button", { name: "Try Again" }));

    await screen.findByText(/^This goes to 1,284 devices/);
    expect(isOff()).toBe(false);
    expect(field("Title").value).toBe("Read a plan");
    expect(document.activeElement).toBe(field("Title"));
  });

  it("points at a link the app cannot open, and sends nothing", async () => {
    const backend = aBackend();
    open();
    await screen.findByText(/^This goes to/);
    await write();
    const link = field("Deep link (optional)");
    await userEvent.type(link, "https://example.test");

    await userEvent.click(send());

    screen.getByText("Start the link with versemate://, or leave it empty.");
    expect(document.activeElement).toBe(link);
    expect(backend.sent).toEqual([]);
  });

  it("keeps what was written when it fails, and says whether some devices may have it", async () => {
    const backend = aBackend();
    open();
    await screen.findByText(/^This goes to/);
    await write();

    for (const [answer, sentence] of [
      [async () => refused(400), "Nothing was sent. Try again."],
      [
        async () => refused(500),
        "This did not finish, and some devices may have it already. Check a phone before you send it again.",
      ],
      [
        async () => {
          throw new Error("offline");
        },
        "This did not finish, and some devices may have it already. Check a phone before you send it again.",
      ],
    ] as const) {
      backend.broadcast = answer;
      await userEvent.click(send());
      await waitFor(() => expect(told("alert")).toEqual([sentence]));
      expect(field("Title").value).toBe("Read a plan");
      expect(field("Body").value).toBe("With a friend");
    }
  });

  it("sends once, however often the button is pressed", async () => {
    const backend = aBackend();
    let answer = () => {};
    backend.broadcast = () =>
      new Promise((arrive) => {
        answer = () => arrive(Response.json({ recipientCount: 1, pruned: 0 }));
      });
    open();
    await screen.findByText(/^This goes to/);
    await write();

    await userEvent.dblClick(send());
    await userEvent.type(word(), "{Enter}");

    expect(backend.sent).toHaveLength(1);
    answer();
    await waitFor(() => expect(told("status")).toEqual(["Sent to 1 device."]));
  });
});
