import { describe, expect, it } from "bun:test";
import { apiAnswers, screen, userEvent, within } from "../../../test/dom";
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

const refused = () => Response.json({ code: "INTERNAL" }, { status: 500 });

function aBackend() {
  const backend = {
    people: [aPerson("Dana", "Whitfield"), aPerson("Sam", "Ortiz", true)],
    listFails: false,
    changeFails: false,
    changes: [] as { path: string; body: unknown }[],
  };
  apiAnswers((path, init) => {
    if (path === "/admin/users")
      return backend.listFails ? refused() : Response.json(backend.people);
    if (init?.method !== "PATCH") return undefined;
    backend.changes.push({ path, body: JSON.parse(String(init.body)) });
    return backend.changeFails ? refused() : Response.json({ success: true });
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
    await userEvent.click(await button("Remove admin: Dana Whitfield"));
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

  it("says that nothing changed for a person when the change is refused", async () => {
    const backend = aBackend();
    backend.changeFails = true;
    open();

    await userEvent.click(await button("Make admin: Dana Whitfield"));

    const told = await screen.findByText(
      "Nothing changed for Dana Whitfield. Try again.",
    );
    expect(told.closest("[role=alert]")).toBeTruthy();
    expect(await button("Make admin: Dana Whitfield")).toBeTruthy();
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
