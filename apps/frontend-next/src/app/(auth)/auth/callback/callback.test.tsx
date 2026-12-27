import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type Tab,
  apiAnswers,
  newTab,
  render,
  screen,
  userEvent,
  waitFor,
} from "frontend-base/src/test/dom";
import { $env } from "frontend-envs";

const { SignIn } = await import("frontend-base");
const { SearchParamsContext } = await import(
  "next/dist/shared/lib/hooks-client-context.shared-runtime"
);
const pages = {
  google: (await import("./google/page")).default,
  apple: (await import("./apple/page")).default,
};

type Provider = keyof typeof pages;

async function leaveFor(provider: Provider, tab: Tab, address: string) {
  tab.open(address);
  render(<SignIn mode="admin" />);
  await userEvent.click(
    screen.getByRole("button", { name: new RegExp(provider, "i") }),
  );
  await waitFor(() =>
    expect(tab.leftFor()).toContain(`/auth/sso/${provider}/redirect`),
  );
}

function comeBack(provider: Provider, tab: Tab, query: string) {
  const Page = pages[provider];
  tab.open(`/auth/callback/${provider}?${query}`);
  render(
    <SearchParamsContext.Provider value={new URLSearchParams(query)}>
      <Page />
    </SearchParamsContext.Provider>,
  );
}

const backToLogin = async () =>
  (await screen.findByRole("link", { name: "Back to Login" })).getAttribute(
    "href",
  );

beforeEach(() => {
  $env.set({ ...$env.get(), ssoGoogleEnabled: true, ssoAppleEnabled: true });
  apiAnswers((path) =>
    path === "/auth/sso/exchange"
      ? Response.json({ accessToken: "a-session", verified: true })
      : undefined,
  );
});

afterEach(() => {
  $env.set({ ...$env.get(), ssoGoogleEnabled: false, ssoAppleEnabled: false });
});

describe.each(["google", "apple"] as const)(
  "signing in with %s",
  (provider) => {
    it.each([
      ["the section of the link", "?next=%2Fadmin%2Fusers", "/admin/users"],
      [
        "the first one, for a link elsewhere",
        "?next=%2F%2Fexample.com",
        "/admin",
      ],
      ["the first one, when sign-in was opened by itself", "", "/admin"],
    ])("opens %s", async (_, query, expected) => {
      const tab = newTab();
      await leaveFor(provider, tab, `/login${query}`);
      comeBack(provider, tab, "code=one-time-code");

      await waitFor(() => expect(tab.leftFor()).toBe(expected));
    });

    it("keeps the section for the next attempt when it is given up", async () => {
      const tab = newTab();
      await leaveFor(provider, tab, "/login?next=%2Fadmin%2Fusers");
      comeBack(provider, tab, "error=access_denied");
      expect(await backToLogin()).toBe("/login?next=%2Fadmin%2Fusers");

      await userEvent.click(screen.getByRole("button", { name: /try again/i }));
      await waitFor(() =>
        expect(tab.leftFor()).toContain(`/auth/sso/${provider}/redirect`),
      );
      comeBack(provider, tab, "code=one-time-code");

      await waitFor(() => expect(tab.leftFor()).toBe("/admin/users"));
    });

    it("returns each tab to its own section", async () => {
      const users = newTab();
      const topics = newTab();
      await leaveFor(provider, users, "/login?next=%2Fadmin%2Fusers");
      await leaveFor(provider, topics, "/login?next=%2Fadmin%2Ftopics");

      comeBack(provider, users, "code=one-time-code");
      await waitFor(() => expect(users.leftFor()).toBe("/admin/users"));
      comeBack(provider, topics, "code=another-code");
      await waitFor(() => expect(topics.leftFor()).toBe("/admin/topics"));
    });
  },
);

it("goes back to a plain sign-in when nothing was asked for", async () => {
  const tab = newTab();
  comeBack("google", tab, "error=access_denied");

  expect(await backToLogin()).toBe("/login");
});
