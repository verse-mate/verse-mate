import { describe, expect, it } from "bun:test";
import {
  apiAnswers,
  screen,
  userEvent,
  waitFor,
  within,
} from "../../../test/dom";
import { PHONE, openSection } from "../frame/section.test-helpers";

const { UserManagement } = await import("./UserManagement");

const aPerson = (firstName: string, lastName: string, is_admin = false) => ({
  id: firstName.toLowerCase(),
  email: `${firstName}.${lastName}@example.test`.toLowerCase(),
  firstName,
  lastName,
  is_admin,
  createdAt: "2024-03-04T12:00:00.000Z",
});

const refused = (status = 400) =>
  Response.json({ code: "INTERNAL" }, { status });

function aBackend() {
  const backend = {
    people: [aPerson("Dana", "Whitfield"), aPerson("Sam", "Ortiz", true)],
    listFails: false,
    changeFails: null as number | null,
    saves: () => Promise.resolve(),
    readsList: () => Promise.resolve(),
    changes: [] as { path: string; body: unknown }[],
  };
  apiAnswers(async (path, init) => {
    if (path === "/admin/users") {
      const answer = backend.listFails
        ? refused()
        : Response.json(backend.people);
      await backend.readsList();
      return answer;
    }
    if (init?.method !== "PATCH") return undefined;
    const body = JSON.parse(String(init.body));
    backend.changes.push({ path, body });
    await backend.saves();
    if (backend.changeFails === 400) return refused();
    backend.people = backend.people.map((one) =>
      path.includes(`/${one.id}/`) ? { ...one, ...body } : one,
    );
    return backend.changeFails
      ? refused(backend.changeFails)
      : Response.json({ success: true });
  });
  return backend;
}

const open = (width?: number) =>
  openSection("/admin/users", <UserManagement />, width);

const button = (name: string) => screen.findByRole("button", { name });

describe("Users", () => {
  it("says that the list did not load, never an empty table, and tries again", async () => {
    const backend = aBackend();
    backend.listFails = true;
    open();

    const failure = await screen.findByText("Could not load the people.");
    expect(screen.queryAllByRole("table")).toHaveLength(0);

    backend.listFails = false;
    await userEvent.click(await button("Try Again"));
    expect(await screen.findByText("Dana Whitfield")).toBeTruthy();
    expect(failure.isConnected).toBe(false);
  });

  it("makes a person an admin and takes it back, where they are in the list", async () => {
    const backend = aBackend();
    open();

    await userEvent.click(await button("Make admin: Dana Whitfield"));
    await screen.findByText("Dana Whitfield is now an admin.");
    await userEvent.click(await button("Remove admin: Dana Whitfield"));
    await screen.findByText("Dana Whitfield is no longer an admin.");
    await button("Make admin: Dana Whitfield");

    expect(backend.changes).toEqual([
      { path: "/admin/user/dana/admin-status", body: { is_admin: true } },
      { path: "/admin/user/dana/admin-status", body: { is_admin: false } },
    ]);
    const names = screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[1].textContent);
    expect(names).toEqual(["Dana Whitfield", "Sam Ortiz"]);
  });

  it("asks for one change when the button is pressed twice", async () => {
    const backend = aBackend();
    let save = () => {};
    backend.saves = () =>
      new Promise((done) => {
        save = done;
      });
    open();
    const make = await button("Make admin: Dana Whitfield");

    await userEvent.click(make);
    expect(make.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(make);
    save();

    await screen.findByText("Dana Whitfield is now an admin.");
    expect(backend.changes).toHaveLength(1);
  });

  it("reads the list again with Refresh", async () => {
    const backend = aBackend();
    open();
    await screen.findByText("Dana Whitfield");
    backend.people = [...backend.people, aPerson("Teo", "Marsh")];

    await userEvent.click(await button("Refresh"));

    await screen.findByText("Teo Marsh");
  });

  it("says that nothing changed for a person when the change is refused", async () => {
    const backend = aBackend();
    backend.changeFails = 400;
    open();

    await userEvent.click(await button("Make admin: Dana Whitfield"));

    const told = await screen.findByText(
      "Nothing changed for Dana Whitfield. Try again.",
    );
    expect(told.closest("[role=alert]")).toBeTruthy();
    expect(await button("Make admin: Dana Whitfield")).toBeTruthy();
  });

  it("does not say that nothing changed when nobody knows, and looks again", async () => {
    const backend = aBackend();
    backend.changeFails = 504;
    open();

    await userEvent.click(await button("Make admin: Dana Whitfield"));

    await screen.findByText(
      "We couldn’t confirm the change for Dana Whitfield. Check it here before you try again.",
    );
    expect(await button("Remove admin: Dana Whitfield")).toBeTruthy();
  });

  it("is not taken back to an older list that arrives after the change", async () => {
    const backend = aBackend();
    open();
    await button("Make admin: Dana Whitfield");
    let arrive = () => {};
    backend.readsList = () =>
      new Promise((done) => {
        arrive = done;
      });
    await userEvent.click(await button("Refresh"));
    const older = arrive;
    backend.readsList = () => new Promise(() => {});

    await userEvent.click(await button("Make admin: Dana Whitfield"));
    await button("Remove admin: Dana Whitfield");
    older();

    await waitFor(() => expect(backend.changes).toHaveLength(1));
    await new Promise((later) => setTimeout(later, 20));
    expect(await button("Remove admin: Dana Whitfield")).toBeTruthy();
  });

  it("shows each person as one block on a phone, with the same facts and action", async () => {
    aBackend();
    open(PHONE);

    const name = await screen.findByText("Dana Whitfield");
    const dana = name.closest("li") as HTMLElement;
    for (const fact of [
      "dana.whitfield@example.test",
      "Regular, created March 4, 2024",
    ])
      expect(within(dana).getByText(fact)).toBeTruthy();
    within(dana).getByRole("button", { name: "Make admin: Dana Whitfield" });
    expect(screen.queryAllByRole("table")).toHaveLength(0);
  });
});
