import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { faker } from "@faker-js/faker";
import { contractApp } from "../contract/contract-app";
import { OPENAPI_SPEC_PATH, openapiDocs } from "../contract/openapi-document";
import shared from "../shared/shared.plugin";
import { FEATURE_FLAGS, FEATURE_FLAG_KEYS } from "./feature-flags.registry";
import {
  FeatureFlagsService,
  syncDeclaredFlags,
} from "./feature-flags.service";
import { pinFlag, setFlag } from "./feature-flags.test-helpers";

const app = contractApp();
const conn = shared.store.db.getOrCreateConnection();
const service = new FeatureFlagsService(shared.store.db, shared.store.cache);
const PASSWORD = "FlagReader1234";
const KEY = FEATURE_FLAGS.READING_PLANS;
let users: string[] = [];
let extraFlags: string[] = [];
let saved: { enabled: boolean; rollout: number; description: string };

async function account(isAdmin = false, email?: string) {
  const address = email ?? `flags-${faker.string.uuid()}@example.test`;
  const { id } = await conn
    .insertInto("user")
    .values({
      email: address,
      firstName: "F",
      lastName: "R",
      emailVerified: true,
      is_admin: isAdmin,
      password: await Bun.password.hash(PASSWORD, {
        algorithm: "bcrypt",
        cost: 4,
      }),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  users.push(id);
  const login = await app.handle(
    new Request("http://localhost/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: address, password: PASSWORD }),
    }),
  );
  const { accessToken } = (await login.json()) as { accessToken: string };
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { id, email: address, call };
}

const signedOut = async (method: string, path: string, body?: unknown) => {
  const res = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return res.status;
};

async function undeclared() {
  const key = `old-${faker.string.alphanumeric(8).toLowerCase()}`;
  await conn.insertInto("feature_flags").values({ key }).execute();
  extraFlags.push(key);
  return key;
}

beforeAll(async () => {
  await service.syncDeclared();
  saved = await conn
    .selectFrom("feature_flags")
    .select(["enabled", "rollout", "description"])
    .where("key", "=", KEY)
    .executeTakeFirstOrThrow();
  await setFlag(conn, service, KEY, { enabled: false, rollout: 0 });
});

afterEach(async () => {
  if (extraFlags.length > 0)
    await conn
      .deleteFrom("feature_flags")
      .where("key", "in", extraFlags)
      .execute();
  if (users.length > 0) {
    await conn
      .deleteFrom("feature_flag_overrides")
      .where("user_id", "in", users)
      .execute();
    await conn.deleteFrom("user").where("id", "in", users).execute();
  }
  await conn
    .updateTable("feature_flags")
    .set({
      enabled: false,
      rollout: 0,
      description: saved.description,
      updated_by: null,
    })
    .where("key", "=", KEY)
    .execute();
  await service.invalidate();
  users = [];
  extraFlags = [];
});

afterAll(async () => {
  await conn
    .updateTable("feature_flags")
    .set(saved)
    .where("key", "=", KEY)
    .execute();
  await service.invalidate();
});

const logged = (spy: ReturnType<typeof spyOn>, event: string) =>
  spy.mock.calls
    .filter((c: unknown[]) => c[0] === event)
    .map((c: unknown[]) => c[1]);

describe("declared flags", () => {
  it("adds a new declared flag off, at 0%, with no pins", async () => {
    await conn.deleteFrom("feature_flags").where("key", "=", KEY).execute();
    await service.syncDeclared();
    const row = await conn
      .selectFrom("feature_flags")
      .selectAll()
      .where("key", "=", KEY)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ enabled: false, rollout: 0 });
    const pins = await conn
      .selectFrom("feature_flag_overrides")
      .select("user_id")
      .where("flag_key", "=", KEY)
      .execute();
    expect(pins).toEqual([]);
  });

  it("keeps the staff's settings when the sync runs again, also twice at once", async () => {
    await conn
      .updateTable("feature_flags")
      .set({ enabled: true, rollout: 40 })
      .where("key", "=", KEY)
      .execute();
    await Promise.all([service.syncDeclared(), service.syncDeclared()]);
    const row = await conn
      .selectFrom("feature_flags")
      .select(["enabled", "rollout"])
      .where("key", "=", KEY)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ enabled: true, rollout: 40 });
  });

  it("logs a flag it adds, and the worker role does not run the sync", async () => {
    await conn.deleteFrom("feature_flags").where("key", "=", KEY).execute();
    const info = spyOn(console, "info").mockImplementation(() => {});
    try {
      await syncDeclaredFlags(service, "worker");
      expect(logged(info, "FEATURE_FLAG_ADDED")).toEqual([]);
      await syncDeclaredFlags(service, "api");
      expect(logged(info, "FEATURE_FLAG_ADDED")).toEqual([{ flag: KEY }]);
    } finally {
      info.mockRestore();
    }
  });
});

describe("startup sync", () => {
  it("retries a failed sync and then succeeds", async () => {
    let calls = 0;
    const flaky = {
      syncDeclared: async () => {
        calls++;
        if (calls < 3) throw new Error("db blip");
      },
    } as unknown as FeatureFlagsService;
    await syncDeclaredFlags(flaky, "api", { attempts: 5, delayMs: 1 });
    expect(calls).toBe(3);
  });

  it("gives up after the attempts so the failure is reported", async () => {
    const broken = {
      syncDeclared: async () => {
        throw new Error("db down");
      },
    } as unknown as FeatureFlagsService;
    await expect(
      syncDeclaredFlags(broken, "all", { attempts: 2, delayMs: 1 }),
    ).rejects.toThrow("db down");
  });
});

describe("GET /features/public", () => {
  const publicFlags = async () => {
    const res = await app.handle(
      new Request("http://localhost/features/public"),
    );
    expect(res.status).toBe(200);
    return (await res.json()) as Record<string, boolean>;
  };
  it("answers a signed-out reader with every declared flag", async () => {
    const flags = await publicFlags();
    expect(Object.keys(flags).sort()).toEqual([...FEATURE_FLAG_KEYS].sort());
    expect(flags[KEY]).toBe(false);
  });

  it("is on only when the flag is on for everyone", async () => {
    await setFlag(conn, service, KEY, { enabled: true, rollout: 0 });
    expect((await publicFlags())[KEY]).toBe(true);
  });

  it("leaves out a rollout share and a pinned account", async () => {
    const ana = await account();
    await pinFlag(conn, KEY, ana.id);
    await setFlag(conn, service, KEY, { enabled: false, rollout: 100 });
    expect((await ana.call("GET", "/features")).body[KEY]).toBe(true);
    expect((await publicFlags())[KEY]).toBe(false);
  });
});

describe("GET /features", () => {
  it("answers 401 signed out", async () => {
    expect(await signedOut("GET", "/features")).toBe(401);
  });

  it("is on for a pinned account and off for another", async () => {
    const ana = await account();
    const bob = await account();
    await pinFlag(conn, KEY, ana.id);
    expect((await ana.call("GET", "/features")).body).toMatchObject({
      [KEY]: true,
    });
    expect((await bob.call("GET", "/features")).body).toMatchObject({
      [KEY]: false,
    });
  });

  it("starts off for shared plans and for their comments", async () => {
    const ana = await account();
    expect((await ana.call("GET", "/features")).body).toMatchObject({
      "plan-groups": false,
      "plan-comments": false,
    });
  });

  it("is off for an account pinned off while the flag is on", async () => {
    const bob = await account();
    const other = await account();
    await conn
      .updateTable("feature_flags")
      .set({ enabled: true })
      .where("key", "=", KEY)
      .execute();
    await service.invalidate();
    await pinFlag(conn, KEY, bob.id, false);
    expect((await bob.call("GET", "/features")).body[KEY]).toBe(false);
    expect((await other.call("GET", "/features")).body[KEY]).toBe(true);
  });

  it("reads Postgres again once the cached definitions are deleted", async () => {
    const reader = await account();
    await reader.call("GET", "/features");
    await conn
      .updateTable("feature_flags")
      .set({ enabled: true })
      .where("key", "=", KEY)
      .execute();
    expect((await reader.call("GET", "/features")).body[KEY]).toBe(false);
    await service.invalidate();
    expect((await reader.call("GET", "/features")).body[KEY]).toBe(true);
  });

  it("is an object of booleans in the OpenAPI document", async () => {
    const res = await contractApp()
      .use(openapiDocs())
      .handle(new Request(`http://localhost${OPENAPI_SPEC_PATH}`));
    const doc = (await res.json()) as any;
    const schema =
      doc.paths["/features"].get.responses["200"].content["application/json"]
        .schema;
    expect(schema.additionalProperties).toMatchObject({ type: "boolean" });
  });

  it("is off when the service cannot read the database", async () => {
    const broken = new FeatureFlagsService(
      {
        getOrCreateConnection: () => ({
          selectFrom: () => {
            throw new Error("down");
          },
        }),
      } as any,
      shared.store.cache,
    );
    const error = spyOn(console, "error").mockImplementation(() => {});
    await shared.store.cache.delete("feature-flags:definitions");
    expect(await broken.isOn(KEY, faker.string.uuid())).toBe(false);
    error.mockRestore();
  });
});

describe("admin /admin/features", () => {
  it("refuses a reader and a signed-out caller on every route", async () => {
    const reader = await account();
    const routes: [string, string, unknown?][] = [
      ["GET", "/admin/features"],
      ["PUT", `/admin/features/${KEY}`, { enabled: true }],
      ["DELETE", `/admin/features/${KEY}`],
      ["GET", `/admin/features/${KEY}/overrides`],
      [
        "PUT",
        `/admin/features/${KEY}/overrides`,
        { email: reader.email, enabled: true },
      ],
      ["DELETE", `/admin/features/${KEY}/overrides/${reader.id}`],
    ];
    for (const [method, path, body] of routes) {
      expect((await reader.call(method, path, body)).status).toBe(403);
      expect(await signedOut(method, path, body)).toBe(401);
    }
    const row = await conn
      .selectFrom("feature_flags")
      .select("enabled")
      .where("key", "=", KEY)
      .executeTakeFirstOrThrow();
    expect(row.enabled).toBe(saved.enabled);
  });

  it("pins by email ignoring case and spaces, with the account's email and author", async () => {
    const staff = await account(true);
    const ana = await account(false, `ana-${faker.string.uuid()}@example.test`);
    const res = await staff.call("PUT", `/admin/features/${KEY}/overrides`, {
      email: `  ${ana.email.toUpperCase()} `,
      enabled: true,
    });
    expect(res.status).toBe(200);
    const pins = (await staff.call("GET", `/admin/features/${KEY}/overrides`))
      .body;
    expect(pins).toMatchObject([
      {
        user_id: ana.id,
        email: ana.email,
        enabled: true,
        created_by_email: staff.email,
      },
    ]);
    const list = (await staff.call("GET", "/admin/features")).body;
    expect(list.find((f: any) => f.key === KEY)).toMatchObject({
      pinned_on: 1,
      pinned_off: 0,
      declared: true,
    });
    expect((await ana.call("GET", "/features")).body[KEY]).toBe(true);
  });

  it("replaces an earlier pin with the new value and author", async () => {
    const first = await account(true);
    const second = await account(true);
    const ana = await account();
    const pin = (who: typeof first, enabled: boolean) =>
      who.call("PUT", `/admin/features/${KEY}/overrides`, {
        email: ana.email,
        enabled,
      });
    await pin(first, true);
    await pin(second, false);
    const pins = (await first.call("GET", `/admin/features/${KEY}/overrides`))
      .body;
    expect(pins).toHaveLength(1);
    expect(pins[0]).toMatchObject({
      enabled: false,
      created_by_email: second.email,
    });
    expect((await ana.call("GET", "/features")).body[KEY]).toBe(false);
    const list = (await first.call("GET", "/admin/features")).body;
    expect(list.find((f: any) => f.key === KEY)).toMatchObject({
      pinned_on: 0,
      pinned_off: 1,
    });
  });

  it("finds an account whose stored email has capitals", async () => {
    const staff = await account(true);
    const ana = await account(false, `Ana-${faker.string.uuid()}@Example.test`);
    const res = await staff.call("PUT", `/admin/features/${KEY}/overrides`, {
      email: ana.email.toLowerCase(),
      enabled: true,
    });
    expect(res.status).toBe(200);
    expect((await ana.call("GET", "/features")).body[KEY]).toBe(true);
  });

  it("refuses an unknown email with a message and changes nothing", async () => {
    const staff = await account(true);
    const res = await staff.call("PUT", `/admin/features/${KEY}/overrides`, {
      email: "nobody@example.test",
      enabled: true,
    });
    expect(res.status).toBe(404);
    expect(res.body.message).toBe("No account has that email");
  });

  it("unpins, and unpinning an account with no pin changes nothing", async () => {
    const staff = await account(true);
    const ana = await account();
    const info = spyOn(console, "info").mockImplementation(() => {});
    await pinFlag(conn, KEY, ana.id);
    const path = `/admin/features/${KEY}/overrides/${ana.id}`;
    expect((await staff.call("DELETE", path)).status).toBe(200);
    expect((await staff.call("DELETE", path)).status).toBe(200);
    expect(logged(info, "FEATURE_FLAG_OVERRIDE_REMOVED")).toEqual([
      { flag: KEY, userId: ana.id, actorId: staff.id, from: true },
    ]);
    info.mockRestore();
    expect((await ana.call("GET", "/features")).body[KEY]).toBe(false);
  });

  it("switches and describes a flag, shows the author, and logs one line", async () => {
    const staff = await account(true);
    const info = spyOn(console, "info").mockImplementation(() => {});
    const res = await staff.call("PUT", `/admin/features/${KEY}`, {
      enabled: true,
      description: "Plans for the team",
    });
    expect(res.status).toBe(200);
    const flag = (await staff.call("GET", "/admin/features")).body.find(
      (f: any) => f.key === KEY,
    );
    expect(flag).toMatchObject({
      enabled: true,
      description: "Plans for the team",
      updated_by_email: staff.email,
    });
    const lines = logged(info, "FEATURE_FLAG_UPDATED");
    info.mockRestore();
    expect(lines).toEqual([
      {
        flag: KEY,
        actorId: staff.id,
        from: {
          enabled: saved.enabled,
          rollout: saved.rollout,
          description: saved.description,
        },
        to: {
          enabled: true,
          rollout: saved.rollout,
          description: "Plans for the team",
        },
      },
    ]);
    const another = await account();
    expect((await another.call("GET", "/features")).body[KEY]).toBe(true);
  });

  it("refuses a rollout of 120 and leaves the flag unchanged", async () => {
    const staff = await account(true);
    const res = await staff.call("PUT", `/admin/features/${KEY}`, {
      rollout: 120,
    });
    expect(res.status).toBe(422);
    const row = await conn
      .selectFrom("feature_flags")
      .select("rollout")
      .where("key", "=", KEY)
      .executeTakeFirstOrThrow();
    expect(Number(row.rollout)).toBe(saved.rollout);
  });

  it("answers 404 for a flag nobody declared", async () => {
    const staff = await account(true);
    expect(
      (await staff.call("PUT", "/admin/features/nope", { enabled: true }))
        .status,
    ).toBe(404);
  });

  it("refuses to delete a declared flag and deletes one no longer used, logging it", async () => {
    const staff = await account(true);
    const gone = await undeclared();
    const info = spyOn(console, "info").mockImplementation(() => {});
    expect((await staff.call("DELETE", `/admin/features/${KEY}`)).status).toBe(
      409,
    );
    const list = (await staff.call("GET", "/admin/features")).body;
    expect(list.find((f: any) => f.key === gone).declared).toBe(false);
    expect((await staff.call("DELETE", `/admin/features/${gone}`)).status).toBe(
      200,
    );
    expect(logged(info, "FEATURE_FLAG_DELETED")).toEqual([
      {
        flag: gone,
        actorId: staff.id,
        before: { enabled: false, rollout: 0, description: "" },
      },
    ]);
    info.mockRestore();
    const after = (await staff.call("GET", "/admin/features")).body;
    expect(after.some((f: any) => f.key === gone)).toBe(false);
  });

  it("refuses to pin an email that two accounts share ignoring case", async () => {
    const staff = await account(true);
    const base = `twin-${faker.string.uuid()}@example.test`;
    await account(false, base);
    await account(false, base.toUpperCase());
    const res = await staff.call("PUT", `/admin/features/${KEY}/overrides`, {
      email: base,
      enabled: true,
    });
    expect(res.status).toBe(409);
    expect(await service.pins(KEY)).toEqual([]);
  });

  it("changes only the fields sent, so two staff saving different fields keep both", async () => {
    const staff = await account(true);
    await Promise.all([
      staff.call("PUT", `/admin/features/${KEY}`, { enabled: true }),
      staff.call("PUT", `/admin/features/${KEY}`, { description: "Both kept" }),
    ]);
    const row = await conn
      .selectFrom("feature_flags")
      .select(["enabled", "description"])
      .where("key", "=", KEY)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ enabled: true, description: "Both kept" });
  });

  it("does not log or stamp an author for an empty change", async () => {
    const staff = await account(true);
    const info = spyOn(console, "info").mockImplementation(() => {});
    expect((await staff.call("PUT", `/admin/features/${KEY}`, {})).status).toBe(
      200,
    );
    expect(logged(info, "FEATURE_FLAG_UPDATED")).toEqual([]);
    info.mockRestore();
    const row = await conn
      .selectFrom("feature_flags")
      .select("updated_by")
      .where("key", "=", KEY)
      .executeTakeFirstOrThrow();
    expect(row.updated_by).toBeNull();
  });

  it("answers 404 when changing or pinning a flag the code no longer declares", async () => {
    const staff = await account(true);
    const old = await undeclared();
    expect(
      (await staff.call("PUT", `/admin/features/${old}`, { enabled: true }))
        .status,
    ).toBe(404);
    expect(
      (
        await staff.call("PUT", `/admin/features/${old}/overrides`, {
          email: staff.email,
          enabled: true,
        })
      ).status,
    ).toBe(404);
  });

  it("clears the cached definitions after a switch, an unpin and a delete", async () => {
    const staff = await account(true);
    const ana = await account();
    const old = await undeclared();
    const cached = async () => {
      await ana.call("GET", "/features");
      return shared.store.cache.get("feature-flags:definitions");
    };
    expect(await cached()).not.toBeNull();
    await staff.call("PUT", `/admin/features/${KEY}`, { enabled: true });
    expect(
      await shared.store.cache.get("feature-flags:definitions"),
    ).toBeNull();
    await pinFlag(conn, KEY, ana.id);
    expect(await cached()).not.toBeNull();
    await staff.call("DELETE", `/admin/features/${KEY}/overrides/${ana.id}`);
    expect(
      await shared.store.cache.get("feature-flags:definitions"),
    ).toBeNull();
    expect(await cached()).not.toBeNull();
    await staff.call("DELETE", `/admin/features/${old}`);
    expect(
      await shared.store.cache.get("feature-flags:definitions"),
    ).toBeNull();
  });

  it("widens and narrows a rollout, logging each change", async () => {
    const staff = await account(true);
    const ana = await account();
    const info = spyOn(console, "info").mockImplementation(() => {});
    const set = (rollout: number) =>
      staff.call("PUT", `/admin/features/${KEY}`, { rollout });
    expect((await set(100)).status).toBe(200);
    expect((await ana.call("GET", "/features")).body[KEY]).toBe(true);
    expect((await set(0)).status).toBe(200);
    expect((await ana.call("GET", "/features")).body[KEY]).toBe(false);
    expect(
      logged(info, "FEATURE_FLAG_UPDATED").map((c: any) => [
        c.from.rollout,
        c.to.rollout,
      ]),
    ).toEqual([
      [0, 100],
      [100, 0],
    ]);
    info.mockRestore();
    expect((await set(-1)).status).toBe(422);
    expect((await set(10.5)).status).toBe(422);
  });

  it("clears the cached definitions on a write and logs one line per pin", async () => {
    const staff = await account(true);
    const ana = await account();
    const info = spyOn(console, "info").mockImplementation(() => {});
    await ana.call("GET", "/features");
    expect(
      await shared.store.cache.get("feature-flags:definitions"),
    ).not.toBeNull();
    await staff.call("PUT", `/admin/features/${KEY}/overrides`, {
      email: ana.email,
      enabled: true,
    });
    expect(
      await shared.store.cache.get("feature-flags:definitions"),
    ).toBeNull();
    expect(logged(info, "FEATURE_FLAG_OVERRIDE_SET")).toEqual([
      { flag: KEY, userId: ana.id, actorId: staff.id, from: null, to: true },
    ]);
    info.mockRestore();
  });
});
