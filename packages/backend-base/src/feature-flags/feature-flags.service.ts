import { sql } from "kysely";
import type { cache, db } from "../shared/shared.plugin";
import { type WorkerRole, runsApiStartup } from "../shared/worker-role";
import {
  DEFINITIONS_CACHE_KEY,
  FEATURE_FLAG_DESCRIPTIONS,
  FEATURE_FLAG_KEYS,
  type FeatureFlagKey,
  isDeclaredFlag,
} from "./feature-flags.registry";
import { type FlagDefinition, resolveFlag } from "./feature-flags.resolve";

const DEFINITIONS_TTL = "60s";

export type FlagUpdate = {
  enabled?: boolean;
  rollout?: number;
  description?: string;
};

export type PinResult =
  | "pinned"
  | "unknown-flag"
  | "unknown-email"
  | "ambiguous-email";

export type DeleteResult = "deleted" | "declared" | "unknown-flag";

const allOff = () =>
  Object.fromEntries(FEATURE_FLAG_KEYS.map((key) => [key, false]));

export class FeatureFlagsService {
  constructor(
    private readonly db: Pick<db, "getOrCreateConnection">,
    private readonly cache: cache,
  ) {}

  private get conn() {
    return this.db.getOrCreateConnection();
  }

  async syncDeclared(): Promise<void> {
    const added = await this.conn
      .insertInto("feature_flags")
      .values(
        FEATURE_FLAG_KEYS.map((key) => ({
          key,
          description: FEATURE_FLAG_DESCRIPTIONS[key as FeatureFlagKey],
        })),
      )
      .onConflict((oc) => oc.column("key").doNothing())
      .returning("key")
      .execute();
    for (const { key } of added)
      console.info("FEATURE_FLAG_ADDED", { flag: key });
    if (added.length > 0) await this.invalidate();
  }

  async forUser(userId: string): Promise<Record<string, boolean>> {
    try {
      const [definitions, pins] = await Promise.all([
        this.definitions(),
        this.pinsOf(userId),
      ]);
      const byKey = new Map(definitions.map((d) => [d.key, d]));
      return Object.fromEntries(
        FEATURE_FLAG_KEYS.map((key) => [
          key,
          resolveFlag(byKey.get(key), pins.get(key), userId),
        ]),
      );
    } catch (error) {
      console.error("Feature flags could not be read; all treated as off", {
        error,
      });
      return allOff();
    }
  }

  /**
   * What a signed-out reader sees: only flags turned on for everyone. A
   * rollout share or a per-account pin needs an account, so it never applies.
   */
  async forEveryone(): Promise<Record<string, boolean>> {
    try {
      const byKey = new Map((await this.definitions()).map((d) => [d.key, d]));
      return Object.fromEntries(
        FEATURE_FLAG_KEYS.map((key) => [key, byKey.get(key)?.enabled === true]),
      );
    } catch (error) {
      console.error("Feature flags could not be read; all treated as off", {
        error,
      });
      return allOff();
    }
  }

  async isOn(key: FeatureFlagKey, userId: string): Promise<boolean> {
    return (await this.forUser(userId))[key] === true;
  }

  async list() {
    const rows = await this.conn
      .selectFrom("feature_flags as f")
      .leftJoin("user as u", "u.id", "f.updated_by")
      .select((eb) => [
        "f.key",
        "f.description",
        "f.enabled",
        "f.rollout",
        "f.updated_at",
        "u.email as updated_by_email",
        eb
          .selectFrom("feature_flag_overrides as o")
          .select(sql<number>`count(*)::int`.as("n"))
          .whereRef("o.flag_key", "=", "f.key")
          .where("o.enabled", "=", true)
          .as("pinned_on"),
        eb
          .selectFrom("feature_flag_overrides as o")
          .select(sql<number>`count(*)::int`.as("n"))
          .whereRef("o.flag_key", "=", "f.key")
          .where("o.enabled", "=", false)
          .as("pinned_off"),
      ])
      .orderBy("f.key")
      .execute();
    return rows.map((row) => ({
      key: row.key,
      description: row.description,
      enabled: row.enabled,
      rollout: Number(row.rollout),
      declared: isDeclaredFlag(row.key),
      pinned_on: Number(row.pinned_on ?? 0),
      pinned_off: Number(row.pinned_off ?? 0),
      updated_by_email: row.updated_by_email,
      updated_at: new Date(row.updated_at).toISOString(),
    }));
  }

  async update(
    key: string,
    changes: FlagUpdate,
    actorId: string,
  ): Promise<boolean> {
    if (!isDeclaredFlag(key)) return false;
    const supplied = stripUndefined(changes);
    const outcome = await this.conn.transaction().execute(async (trx) => {
      const before = await trx
        .selectFrom("feature_flags")
        .select(["enabled", "rollout", "description"])
        .where("key", "=", key)
        .forUpdate()
        .executeTakeFirst();
      if (!before) return null;
      if (Object.keys(supplied).length === 0) return { before, changed: false };
      await trx
        .updateTable("feature_flags")
        .set({ ...supplied, updated_by: actorId, updated_at: new Date() })
        .where("key", "=", key)
        .execute();
      return { before, changed: true };
    });
    if (!outcome) return false;
    if (!outcome.changed) return true;
    console.info("FEATURE_FLAG_UPDATED", {
      flag: key,
      actorId,
      from: outcome.before,
      to: { ...outcome.before, ...supplied },
    });
    await this.invalidate();
    return true;
  }

  async remove(key: string, actorId: string): Promise<DeleteResult> {
    if (isDeclaredFlag(key)) return "declared";
    const before = await this.conn
      .deleteFrom("feature_flags")
      .where("key", "=", key)
      .returning(["enabled", "rollout", "description"])
      .executeTakeFirst();
    if (!before) return "unknown-flag";
    console.info("FEATURE_FLAG_DELETED", { flag: key, actorId, before });
    await this.invalidate();
    return "deleted";
  }

  async pins(key: string) {
    const rows = await this.conn
      .selectFrom("feature_flag_overrides as o")
      .innerJoin("user as u", "u.id", "o.user_id")
      .leftJoin("user as a", "a.id", "o.created_by")
      .select([
        "o.user_id",
        "u.email",
        "o.enabled",
        "a.email as created_by_email",
        "o.created_at",
      ])
      .where("o.flag_key", "=", key)
      .orderBy("o.created_at", "desc")
      .execute();
    return rows.map((row) => ({
      user_id: row.user_id,
      email: row.email,
      enabled: row.enabled,
      created_by_email: row.created_by_email,
      created_at: new Date(row.created_at).toISOString(),
    }));
  }

  async pin(
    key: string,
    email: string,
    enabled: boolean,
    actorId: string,
  ): Promise<PinResult> {
    const flag = await this.conn
      .selectFrom("feature_flags")
      .select("key")
      .where("key", "=", key)
      .executeTakeFirst();
    if (!flag || !isDeclaredFlag(key)) return "unknown-flag";
    const accounts = await this.conn
      .selectFrom("user")
      .select("id")
      .where(sql`lower(trim(email))`, "=", email.trim().toLowerCase())
      .limit(2)
      .execute();
    if (accounts.length === 0) return "unknown-email";
    if (accounts.length > 1) return "ambiguous-email";
    const account = accounts[0];
    const previous = await this.conn
      .selectFrom("feature_flag_overrides")
      .select("enabled")
      .where("flag_key", "=", key)
      .where("user_id", "=", account.id)
      .executeTakeFirst();
    await this.conn
      .insertInto("feature_flag_overrides")
      .values({
        flag_key: key,
        user_id: account.id,
        enabled,
        created_by: actorId,
      })
      .onConflict((oc) =>
        oc.columns(["flag_key", "user_id"]).doUpdateSet({
          enabled,
          created_by: actorId,
          created_at: new Date(),
        }),
      )
      .execute();
    console.info("FEATURE_FLAG_OVERRIDE_SET", {
      flag: key,
      userId: account.id,
      actorId,
      from: previous?.enabled ?? null,
      to: enabled,
    });
    await this.invalidate();
    return "pinned";
  }

  async unpin(key: string, userId: string, actorId: string): Promise<void> {
    const removed = await this.conn
      .deleteFrom("feature_flag_overrides")
      .where("flag_key", "=", key)
      .where("user_id", "=", userId)
      .returning("enabled")
      .executeTakeFirst();
    if (!removed) return;
    console.info("FEATURE_FLAG_OVERRIDE_REMOVED", {
      flag: key,
      userId,
      actorId,
      from: removed.enabled,
    });
    await this.invalidate();
  }

  async invalidate(): Promise<void> {
    try {
      await this.cache.delete(DEFINITIONS_CACHE_KEY);
    } catch (error) {
      console.warn("Feature flag cache could not be cleared", { error });
    }
  }

  private async definitions(): Promise<FlagDefinition[]> {
    try {
      const cached = await this.cache.get<FlagDefinition[]>(
        DEFINITIONS_CACHE_KEY,
      );
      if (cached) return cached;
    } catch (error) {
      console.warn("Feature flags could not be read from the cache", { error });
    }
    const rows = await this.conn
      .selectFrom("feature_flags")
      .select(["key", "enabled", "rollout"])
      .execute();
    const definitions = rows.map((r) => ({ ...r, rollout: Number(r.rollout) }));
    try {
      await this.cache.set(DEFINITIONS_CACHE_KEY, definitions, DEFINITIONS_TTL);
    } catch (error) {
      console.warn("Feature flags could not be cached", { error });
    }
    return definitions;
  }

  private async pinsOf(userId: string): Promise<Map<string, boolean>> {
    const rows = await this.conn
      .selectFrom("feature_flag_overrides")
      .select(["flag_key", "enabled"])
      .where("user_id", "=", userId)
      .execute();
    return new Map(rows.map((r) => [r.flag_key, r.enabled]));
  }
}

const stripUndefined = (changes: FlagUpdate): FlagUpdate =>
  Object.fromEntries(
    Object.entries(changes).filter(([, value]) => value !== undefined),
  );

export const syncDeclaredFlags = async (
  service: FeatureFlagsService,
  role: WorkerRole,
  { attempts = 5, delayMs = 2000 } = {},
) => {
  if (!runsApiStartup(role)) return;
  for (let attempt = 1; ; attempt++) {
    try {
      await service.syncDeclared();
      return;
    } catch (error) {
      if (attempt >= attempts) throw error;
      await Bun.sleep(delayMs * attempt);
    }
  }
};
