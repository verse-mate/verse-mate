import type { Conn } from "../shared/shared.plugin";

export type { Conn };

export async function holdPeople(
  conn: Conn,
  ...ids: string[]
): Promise<boolean> {
  const held = await conn
    .selectFrom("user")
    .select("id")
    .where("id", "in", ids)
    .orderBy("id")
    .forShare()
    .execute();
  return held.length === new Set(ids).size;
}
