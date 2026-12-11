import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { contractApp } from "../contract/contract-app";
import shared from "../shared/shared.plugin";
import { adminGuard } from "./admin.utils";
import { authGuard } from "./auth.utils";

type Hook = { fn?: unknown } | unknown;
type Route = { method: string; path: string; hooks: Record<string, unknown> };

const app = contractApp();
const routes = app.routes as unknown as Route[];
const name = (route: Route) => `${route.method} ${route.path}`;

const GUARD_BODY = { name: "Error", message: "Invalid bearer token" };
const guardHooks = new Set<unknown>([
  ...Object.values(authGuard),
  ...Object.values(adminGuard),
]);

const hookFunctions = (route: Route) =>
  Object.values(route.hooks ?? {})
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .map((hook: Hook) =>
      typeof hook === "object" && hook !== null && "fn" in hook
        ? hook.fn
        : hook,
    );

const guarded = routes.filter((route) =>
  hookFunctions(route).some((fn) => guardHooks.has(fn)),
);

const CREDENTIAL_ROUTES = new Set([
  "POST /auth/login",
  "POST /auth/sso",
  "POST /auth/sso/exchange",
]);

const GUEST_ROUTES = new Set([
  "GET /bible/explanation/audio/:explanationId",
  "GET /bible/explanation/audio/jobs/:jobId",
]);

const SESSION_ROUTES_WITHOUT_A_DECLARED_401 = new Set([
  "POST /bible/book/:bookId/introduction/mark-viewed",
  "GET /support/conversations/:id/messages",
  "POST /support/conversations/:id/messages",
  "POST /api/version-policy",
]);

const signedIn = routes.filter(
  (route) =>
    !guarded.includes(route) &&
    !CREDENTIAL_ROUTES.has(name(route)) &&
    !GUEST_ROUTES.has(name(route)) &&
    ((route.hooks.response as Record<string, unknown> | undefined)?.["401"] !==
      undefined ||
      SESSION_ROUTES_WITHOUT_A_DECLARED_401.has(name(route))),
);

let reported: ReturnType<typeof spyOn>;

beforeEach(async () => {
  await shared.store.cache.delete("rate-limit:coach:ip:unknown");
  reported = spyOn(shared.decorator.posthog, "captureException");
});

afterEach(() => {
  expect(reported).not.toHaveBeenCalled();
  reported.mockRestore();
});

const anonymous = (route: Route) => {
  const url = `http://localhost${route.path.replace(/:[A-Za-z_]+/g, "x")}`;
  const hasBody = !["GET", "HEAD"].includes(route.method);
  return app.handle(
    new Request(url, {
      method: route.method,
      headers: hasBody ? { "content-type": "application/json" } : {},
      body: hasBody ? "{}" : undefined,
    }),
  );
};

describe("routes behind the session guard", () => {
  it("include the signed-in reading plans and the admin routes", () => {
    const names = guarded.map(name);
    expect(names).toContain("GET /reading-plans/me");
    expect(names).toContain("GET /admin/explanations");
  });

  it.each(guarded.map((r) => [name(r), r] as const))(
    "%s answers an anonymous call without its inputs with the guard's 401",
    async (_, route) => {
      const response = await anonymous(route);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(GUARD_BODY);
    },
  );
});

describe("routes that check the session themselves", () => {
  it("include bookmarks, coach and support", () => {
    const names = signedIn.map(name);
    expect(names).toContain("POST /bible/book/bookmark/add");
    expect(names).toContain("PUT /coach/zoom-link");
    expect(names).toContain("POST /support/conversations");
  });

  it.each(signedIn.map((r) => [name(r), r] as const))(
    "%s answers an anonymous call without its inputs with 401",
    async (_, route) => {
      const response = await anonymous(route);
      expect(response.status).toBe(401);
      expect((await response.json()).error).toBe("UNAUTHORIZED");
    },
  );
});
