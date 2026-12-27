import { spyOn } from "bun:test";
import { FEATURE_FLAGS } from "../feature-flags/feature-flags.registry";
import { pinFlag } from "../feature-flags/feature-flags.test-helpers";
import { conn, signedIn } from "../moderation/moderation.test-helpers";
import { addDays } from "../reading-plans/plan-schedule";
import { noticeJobs } from "./notices/notice-jobs";

export const told = spyOn(noticeJobs, "tell").mockResolvedValue(undefined);

export const PLAN = "hope";
export const PLAN_DAYS = 7;

export const today = () => new Date().toISOString().slice(0, 10);
export const inDays = (days: number) => addDays(today(), days);

type Flags = { plans?: boolean; groups?: boolean };

export async function friend(
  firstName: string,
  { plans = true, groups = true }: Flags = {},
) {
  const reader = await signedIn({ firstName, lastName: "Lima" });
  await pinFlag(conn(), FEATURE_FLAGS.READING_PLANS, reader.id, plans);
  await pinFlag(conn(), FEATURE_FLAGS.PLAN_GROUPS, reader.id, groups);
  return reader;
}

export type Friend = Awaited<ReturnType<typeof friend>>;

export const share = (
  host: Friend,
  fields: { slug?: string; start_date?: string; today?: string } = {},
) =>
  host.call("POST", "/plan-groups", {
    slug: PLAN,
    start_date: inDays(1),
    today: today(),
    ...fields,
  });

export async function shared(
  host: Friend,
  fields: Parameters<typeof share>[1] = {},
) {
  const { status, body } = await share(host, fields);
  if (status !== 200) throw new Error(`not shared: ${JSON.stringify(body)}`);
  return body as {
    group: { id: string; invite_code: string; [key: string]: unknown };
    run: { subscription_id: string; [key: string]: unknown };
    badges_earned: { kind: string; level: number }[];
  };
}

export const startAlone = async (
  reader: Friend,
  { slug = PLAN, daysAgo = 0 }: { slug?: string; daysAgo?: number } = {},
) => {
  const { body } = await reader.call("POST", "/reading-plans/me", {
    slug,
    today: today(),
  });
  const id = body.run.subscription_id as string;
  if (daysAgo > 0)
    await conn()
      .updateTable("user_reading_plans")
      .set({ start_date: inDays(-daysAgo) })
      .where("subscription_id", "=", id)
      .execute();
  return id;
};

export async function finishDay(reader: Friend, run: string, day: number) {
  const plan = await conn()
    .selectFrom("user_reading_plans")
    .select("plan_id")
    .where("subscription_id", "=", run)
    .executeTakeFirstOrThrow();
  const passages = await conn()
    .selectFrom("reading_plan_segments")
    .select("position")
    .where("plan_id", "=", plan.plan_id)
    .where("day_number", "=", day)
    .execute();
  const { devotional_text } = await conn()
    .selectFrom("reading_plan_days")
    .select("devotional_text")
    .where("plan_id", "=", plan.plan_id)
    .where("day_number", "=", day)
    .executeTakeFirstOrThrow();
  const positions = passages.map((passage) => passage.position);
  for (const position of devotional_text ? [0, ...positions] : positions)
    await reader.call("PUT", `/reading-plans/me/${run}/progress`, {
      day_number: day,
      position,
      completed: true,
      today: today(),
    });
}

export const runOf = async (reader: Friend, run: string, on = today()) =>
  (await reader.call("GET", `/reading-plans/me/${run}?today=${on}`)).body;

export const groupOf = (reader: Friend, group: string, on = today()) =>
  reader.call("GET", `/plan-groups/${group}?today=${on}`);

export const groupsOf = (hostId: string) =>
  conn()
    .selectFrom("plan_groups")
    .selectAll()
    .where("host_id", "=", hostId)
    .execute();

export async function addMember(group: string, reader: Friend) {
  const run = await startAlone(reader);
  await conn()
    .insertInto("plan_group_members")
    .values({ group_id: group, user_id: reader.id, subscription_id: run })
    .execute();
}

export const join = (reader: Friend, code: string, on = today()) =>
  reader.call("POST", `/plan-groups/invitations/${code}/join`, { today: on });

export const talking = (host: Friend, on: boolean) =>
  pinFlag(conn(), FEATURE_FLAGS.PLAN_COMMENTS, host.id, on);
