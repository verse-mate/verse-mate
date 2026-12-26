import { describe, expect, it } from "bun:test";
import {
  apiAnswers,
  newTab,
  render,
  screen,
  userEvent,
  waitFor,
} from "../../test/dom";

const { SignIn } = await import("./index");

const TOKEN = "header.eyJzdWIiOiJzdGFmZiJ9.signature";

const field = (type: "email" | "password") =>
  document.querySelector(`input[type="${type}"]`) as HTMLInputElement;

async function signInByEmail() {
  const user = userEvent.setup();
  await user.type(field("email"), "staff@example.test");
  await user.type(field("password"), "a-long-password-1");
  await user.click(screen.getByRole("button", { name: "Login" }));
}

describe("signing in to the admin by email", () => {
  it.each([
    [
      "the section of the link",
      "?next=%2Fadmin%2Fusers%3Fpage%3D2",
      "/admin/users?page=2",
    ],
    [
      "the first one, for a link elsewhere",
      "?next=https%3A%2F%2Fexample.com%2Fadmin",
      "/admin",
    ],
    ["the first one, when sign-in was opened by itself", "", "/admin"],
  ])("opens %s", async (_, query, expected) => {
    apiAnswers((path) =>
      path === "/auth/login"
        ? Response.json({ accessToken: TOKEN })
        : undefined,
    );
    const tab = newTab();
    localStorage.setItem("redirectTo", "/?bookId=1&verseId=1");
    tab.open(`/login${query}`);
    render(<SignIn mode="admin" />);

    await signInByEmail();

    await waitFor(() => expect(tab.leftFor()).toBe(expected));
  });
});
