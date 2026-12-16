import type { db } from "../shared/shared.plugin";

type Conn = ReturnType<db["getOrCreateConnection"]>;

export async function declareFlag(conn: Conn, key: string) {
  await conn
    .insertInto("feature_flags")
    .values({ key })
    .onConflict((oc) => oc.column("key").doNothing())
    .execute();
}

export async function pinFlag(
  conn: Conn,
  key: string,
  userId: string,
  enabled = true,
) {
  await declareFlag(conn, key);
  await conn
    .insertInto("feature_flag_overrides")
    .values({ flag_key: key, user_id: userId, enabled })
    .onConflict((oc) =>
      oc.columns(["flag_key", "user_id"]).doUpdateSet({ enabled }),
    )
    .execute();
}
