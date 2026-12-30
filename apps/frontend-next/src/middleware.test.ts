import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { NextRequest } from "next/server";
import { middleware } from "./middleware";

function visit(path: string, token?: string) {
  return middleware(
    new NextRequest(`https://admin.example.test${path}`, {
      headers: token ? { cookie: `accessToken=${token}` } : {},
    }),
  );
}

async function whereTo(path: string, token?: string) {
  const location = (await visit(path, token)).headers.get("location");
  return location?.replace("https://admin.example.test", "") ?? null;
}

const api = spyOn(globalThis, "fetch");

function apiAnswers(answer: { is_admin: boolean } | "refused" | "down") {
  api.mockImplementation((async () => {
    if (answer === "down") throw new Error("no answer");
    if (answer === "refused") return new Response("{}", { status: 401 });
    return Response.json(answer);
  }) as unknown as typeof fetch);
}

afterEach(() => {
  api.mockReset();
});

describe("admin middleware", () => {
  it("serves the sign-in callback pages with no Referer for anything they load", async () => {
    for (const path of [
      "/auth/callback/google?code=one-time-code",
      "/auth/callback/apple?code=one-time-code",
    ]) {
      const response = await visit(path);
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("location")).toBeNull();
    }
  });

  it("leaves the referrer policy of the login page alone", async () => {
    const response = await visit("/login");

    expect(response.headers.get("referrer-policy")).toBeNull();
  });
});

describe("the address opened before signing in", () => {
  it("goes along when nobody is signed in", async () => {
    expect(await whereTo("/admin/users")).toBe("/login?next=%2Fadmin%2Fusers");
    expect(await whereTo("/admin/users?page=2")).toBe(
      "/login?next=%2Fadmin%2Fusers%3Fpage%3D2",
    );
  });

  it("goes along when the API refuses the session, and when it does not answer", async () => {
    apiAnswers("refused");
    expect(await whereTo("/admin/topics", "ended")).toBe(
      "/login?next=%2Fadmin%2Ftopics",
    );
    apiAnswers("down");
    expect(await whereTo("/admin/topics", "any")).toBe(
      "/login?next=%2Fadmin%2Ftopics",
    );
  });

  it("goes along with the message for an account that is not staff", async () => {
    apiAnswers({ is_admin: false });
    expect(await whereTo("/admin/topics", "reader")).toBe(
      "/login?error=admin_required&next=%2Fadmin%2Ftopics",
    );
    expect(await whereTo("/login?next=%2Fadmin%2Ftopics", "reader")).toBe(
      "/login?error=admin_required&next=%2Fadmin%2Ftopics",
    );
  });

  it("opens for staff who are already signed in", async () => {
    apiAnswers({ is_admin: true });
    expect(
      await whereTo("/login?next=%2Fadmin%2Fusers%3Fpage%3D2", "staff"),
    ).toBe("/admin/users?page=2");
    expect(await whereTo("/login", "staff")).toBe("/admin");
    expect(
      await whereTo("/login?next=https%3A%2F%2Fexample.com%2Fadmin", "staff"),
    ).toBe("/admin");
  });

  it("carries nothing the framework added to it", async () => {
    expect(await whereTo("/admin/users?_rsc=1abc")).toBe(
      "/login?next=%2Fadmin%2Fusers",
    );
  });

  it("is left out when it is the first one or names no section", async () => {
    expect(await whereTo("/")).toBe("/login");
    expect(await whereTo("/admin")).toBe("/login");
    apiAnswers({ is_admin: false });
    expect(await whereTo("/admin", "reader")).toBe(
      "/login?error=admin_required",
    );
  });
});
