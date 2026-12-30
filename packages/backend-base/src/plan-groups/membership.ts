import { sql } from "database";
import { addDays, dayDate } from "../reading-plans/plan-schedule";
import type { Conn } from "../shared/shared.plugin";
import { newInviteCode } from "./invite-code";

export const MOST_PEOPLE = 5;

export const invitationCloses = (startDate: string, duration: number) =>
  new Date(`${addDays(dayDate(startDate, duration), 1)}T12:00:00Z`);

export interface Group {
  id: string;
  plan_id: number;
  start_date: string;
  host_id: string;
  invite_code: string;
}

const groups = (conn: Conn) =>
  conn
    .selectFrom("plan_groups")
    .select(["id", "plan_id", "host_id", "invite_code"])
    .select(
      sql<string>`to_char(plan_groups.start_date, 'YYYY-MM-DD')`.as(
        "start_date",
      ),
    );

export const findGroup = (
  conn: Conn,
  groupId: string,
): Promise<Group | undefined> =>
  groups(conn).where("id", "=", groupId).executeTakeFirst();

export const holdGroup = (
  trx: Conn,
  groupId: string,
): Promise<Group | undefined> =>
  groups(trx).where("id", "=", groupId).forNoKeyUpdate().executeTakeFirst();

export const findGroupByCode = (
  conn: Conn,
  code: string,
): Promise<Group | undefined> =>
  groups(conn).where("invite_code", "=", code).executeTakeFirst();

export const holdGroupByCode = (
  trx: Conn,
  code: string,
): Promise<Group | undefined> =>
  groups(trx)
    .where("invite_code", "=", code)
    .forNoKeyUpdate()
    .executeTakeFirst();

export const membershipsOf = (conn: Conn, groupId: string) =>
  conn
    .selectFrom("plan_group_members")
    .select(["user_id", "subscription_id", "left_at", "removed"])
    .where("group_id", "=", groupId)
    .execute();

export const blockedWithAny = async (
  conn: Conn,
  userId: string,
  people: string[],
) =>
  (await conn
    .selectFrom("user_blocks")
    .select("blocker_id")
    .where((eb) =>
      eb.or([
        eb.and([eb("blocker_id", "=", userId), eb("blocked_id", "in", people)]),
        eb.and([eb("blocked_id", "=", userId), eb("blocker_id", "in", people)]),
      ]),
    )
    .limit(1)
    .executeTakeFirst()) !== undefined;

export const enter = (
  trx: Conn,
  member: { group_id: string; user_id: string; subscription_id: string },
) =>
  trx
    .insertInto("plan_group_members")
    .values(member)
    .onConflict((oc) =>
      oc.columns(["group_id", "user_id"]).doUpdateSet({
        subscription_id: member.subscription_id,
        joined_at: sql`CURRENT_TIMESTAMP`,
        left_at: null,
        removal_seen_at: null,
      }),
    )
    .execute();

export const isMember = async (conn: Conn, groupId: string, userId: string) =>
  (await conn
    .selectFrom("plan_group_members")
    .select("user_id")
    .where("group_id", "=", groupId)
    .where("user_id", "=", userId)
    .where("left_at", "is", null)
    .executeTakeFirst()) !== undefined;

export const wasIn = async (conn: Conn, groupId: string, userId: string) =>
  (await membershipsOf(conn, groupId)).some(
    ({ user_id, left_at }) => user_id === userId && left_at,
  );

export const peopleIn = async (conn: Conn, groupId: string) =>
  (await membershipsOf(conn, groupId)).filter(({ left_at }) => !left_at).length;

export const moveDates = (trx: Conn, groupId: string, startDate: string) =>
  trx
    .updateTable("plan_groups")
    .set({ start_date: startDate })
    .where("id", "=", groupId)
    .execute();

export const groupOfRun = async (conn: Conn, subscriptionId: string) =>
  (
    await conn
      .selectFrom("plan_group_members")
      .select("group_id")
      .where("subscription_id", "=", subscriptionId)
      .where("left_at", "is", null)
      .executeTakeFirst()
  )?.group_id;

export const removedFrom = async (conn: Conn, subscriptionId: string) =>
  (
    await conn
      .selectFrom("plan_group_members")
      .select("group_id")
      .where("subscription_id", "=", subscriptionId)
      .where("removed", "=", true)
      .where("removal_seen_at", "is", null)
      .orderBy("left_at", "desc")
      .limit(1)
      .executeTakeFirst()
  )?.group_id;

export const groupsOfRuns = async (conn: Conn, subscriptionIds: string[]) => {
  if (subscriptionIds.length === 0) return new Map<string, string>();
  const rows = await conn
    .selectFrom("plan_group_members")
    .select(["subscription_id", "group_id"])
    .where("subscription_id", "in", subscriptionIds)
    .where("left_at", "is", null)
    .execute();
  return new Map(rows.map((row) => [row.subscription_id, row.group_id]));
};

export async function openGroup(
  trx: Conn,
  host: {
    user_id: string;
    subscription_id: string;
    plan_id: number;
    start_date: string;
  },
): Promise<string> {
  const { id } = await trx
    .insertInto("plan_groups")
    .values({
      plan_id: host.plan_id,
      start_date: host.start_date,
      host_id: host.user_id,
      invite_code: newInviteCode(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await enter(trx, {
    group_id: id,
    user_id: host.user_id,
    subscription_id: host.subscription_id,
  });
  return id;
}

export const replaceCode = (trx: Conn, groupId: string) =>
  trx
    .updateTable("plan_groups")
    .set({ invite_code: newInviteCode() })
    .where("id", "=", groupId)
    .execute();
