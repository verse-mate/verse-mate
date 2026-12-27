import { eraseComments } from "../moderation/comments/erase-comments";
import { holdPeople } from "../moderation/moderation.db";
import { lockReader } from "../reading-plans/reader-lock";
import type { Conn } from "../shared/shared.plugin";
import { newInviteCode } from "./invite-code";
import { type Group, holdGroup } from "./membership";

export async function eraseWords(
  trx: Conn,
  place: { group_id: string; author_id?: string },
) {
  let words = trx.selectFrom("comments").where("group_id", "=", place.group_id);
  if (place.author_id) words = words.where("author_id", "=", place.author_id);
  const writers = await words.select("author_id").distinct().execute();
  if (writers.length === 0) return;
  await holdPeople(trx, ...writers.map(({ author_id }) => author_id));
  await eraseComments(
    trx,
    await words.select("id").orderBy("id").forUpdate().execute(),
  );
}

export async function takeOut(
  trx: Conn,
  group: Pick<Group, "id" | "host_id">,
  userId: string,
  { removed = false, deleteComments = false } = {},
): Promise<boolean> {
  const { numUpdatedRows } = await trx
    .updateTable("plan_group_members")
    .set({ left_at: new Date(), removed })
    .where("group_id", "=", group.id)
    .where("user_id", "=", userId)
    .where("left_at", "is", null)
    .executeTakeFirst();
  if (Number(numUpdatedRows) === 0) return false;
  if (deleteComments)
    await eraseWords(trx, { group_id: group.id, author_id: userId });
  const next = await trx
    .selectFrom("plan_group_members")
    .select("user_id")
    .where("group_id", "=", group.id)
    .where("left_at", "is", null)
    .orderBy("joined_at")
    .orderBy("user_id")
    .limit(1)
    .executeTakeFirst();
  if (!next) await eraseGroup(trx, group.id);
  else if (group.host_id === userId)
    await handOver(trx, group.id, next.user_id);
  return true;
}

const handOver = (trx: Conn, groupId: string, hostId: string) =>
  trx
    .updateTable("plan_groups")
    .set({ host_id: hostId, invite_code: newInviteCode() })
    .where("id", "=", groupId)
    .execute();

async function eraseGroup(trx: Conn, groupId: string) {
  await eraseWords(trx, { group_id: groupId });
  await trx.deleteFrom("plan_groups").where("id", "=", groupId).execute();
}

const groupsEverWith = async (conn: Conn, userId: string) =>
  (
    await conn
      .selectFrom("plan_group_members")
      .select("group_id")
      .where("user_id", "=", userId)
      .orderBy("group_id")
      .execute()
  ).map(({ group_id }) => group_id);

export async function holdGroupsOf(
  trx: Conn,
  userId: string,
): Promise<Group[] | undefined> {
  const held = new Map<string, Group>();
  for (const id of await groupsEverWith(trx, userId)) {
    const group = await holdGroup(trx, id);
    if (group) held.set(id, group);
  }
  await lockReader(trx, userId);
  const now = await groupsEverWith(trx, userId);
  return now.every((id) => held.has(id)) ? [...held.values()] : undefined;
}
