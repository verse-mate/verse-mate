import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { requireNotetaker } from "../coach/coach.plugin";
import { contractApp } from "../contract/contract-app";
import { adminApiKeyGuard } from "../middleware/admin-api-key";
import cacheConstants from "../shared/cache.constants";
import shared from "../shared/shared.plugin";
import { createTestUser } from "../shared/test-helpers";
import { adminGuard } from "./admin.utils";
import { authGuard, sessionChecks } from "./auth.utils";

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

const checksSession = (fn: unknown) =>
  fn === requireNotetaker ||
  fn === adminApiKeyGuard ||
  (typeof fn === "function" && sessionChecks.has(fn));

const declares401 = (route: Route) =>
  (route.hooks.response as Record<string, unknown> | undefined)?.["401"] !==
  undefined;

const signedIn = routes.filter(
  (route) =>
    !guarded.includes(route) &&
    !CREDENTIAL_ROUTES.has(name(route)) &&
    !GUEST_ROUTES.has(name(route)) &&
    (declares401(route) || hookFunctions(route).some(checksSession)),
);

let reported: ReturnType<typeof spyOn>;
let reader: Awaited<ReturnType<typeof createTestUser>>;
let revoked: Awaited<ReturnType<typeof createTestUser>>;

beforeAll(async () => {
  reader = await createTestUser();
  revoked = await createTestUser();
  await shared.store.cache.delete(cacheConstants.accessToken(revoked.userId));
});

beforeEach(async () => {
  await shared.store.cache.delete("rate-limit:coach:ip:unknown");
  reported = spyOn(shared.decorator.posthog, "captureException");
});

afterEach(() => {
  const calls = reported.mock.calls.length;
  reported.mockRestore();
  expect(calls).toBe(0);
});

const call = (route: Route, accessToken?: string) => {
  const url = `http://localhost${route.path.replace(/:[A-Za-z_]+/g, "x")}`;
  const hasBody = !["GET", "HEAD"].includes(route.method);
  const headers: Record<string, string> = {};
  if (hasBody) headers["content-type"] = "application/json";
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  return app.handle(
    new Request(url, {
      method: route.method,
      headers,
      body: hasBody ? "{}" : undefined,
    }),
  );
};

const adminOnly = guarded.filter((route) =>
  hookFunctions(route).includes(adminGuard.transform),
);

describe("routes behind the session guard", () => {
  it("include the signed-in reading plans and the admin routes", () => {
    const names = guarded.map(name);
    expect(names).toContain("GET /reading-plans/me");
    expect(names).toContain("GET /admin/explanations");
  });

  it.each(guarded.map((r) => [name(r), r] as const))(
    "%s answers an anonymous call without its inputs with the guard's 401",
    async (_, route) => {
      const response = await call(route);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(GUARD_BODY);
    },
  );

  it.each(guarded.map((r) => [name(r), r] as const))(
    "%s answers a revoked token without its inputs with 401",
    async (_, route) => {
      const response = await call(route, revoked.accessToken);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        name: "Error",
        message: "Bearer token not in redis",
      });
    },
  );

  it.each(adminOnly.map((r) => [name(r), r] as const))(
    "%s answers a reader who is not an admin with 403",
    async (_, route) => {
      const response = await call(route, reader.accessToken);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        name: "Error",
        message: "Admin access required",
      });
    },
  );
});

describe("routes that check the session themselves", () => {
  it("include bookmarks, coach and support", () => {
    const names = signedIn.map(name);
    expect(names).toContain("POST /bible/book/bookmark/add");
    expect(names).toContain("PUT /coach/zoom-link");
    expect(names).toContain("POST /support/conversations");
    expect(names).toContain("POST /support/conversations/:id/messages");
    expect(names).toContain(
      "POST /bible/book/:bookId/introduction/mark-viewed",
    );
    expect(names).toContain("POST /api/version-policy");
  });

  it.each(signedIn.map((r) => [name(r), r] as const))(
    "%s answers an anonymous call without its inputs with 401",
    async (_, route) => {
      const response = await call(route);
      expect(response.status).toBe(401);
      expect((await response.json()).error).toBe("UNAUTHORIZED");
    },
  );

  it.each(
    signedIn
      .filter((route) =>
        hookFunctions(route).some(
          (fn) => typeof fn === "function" && sessionChecks.has(fn),
        ),
      )
      .map((r) => [name(r), r] as const),
  )(
    "%s answers a revoked token without its inputs with 401",
    async (_, route) => {
      const response = await call(route, revoked.accessToken);
      expect(response.status).toBe(401);
      expect((await response.json()).error).toBe("UNAUTHORIZED");
    },
  );
});
