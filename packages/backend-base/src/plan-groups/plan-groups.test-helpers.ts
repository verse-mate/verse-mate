import { afterEach, beforeEach, spyOn } from "bun:test";
import { FEATURE_FLAGS } from "../feature-flags/feature-flags.registry";
import { pinFlag } from "../feature-flags/feature-flags.test-helpers";
import {
  type CheckResult,
  CommentCheck,
} from "../moderation/check/comment-check";
import { setCommentAudience } from "../moderation/comments/comment-audience";
import { moderationJobs } from "../moderation/moderation.jobs";
import {
  agree,
  answering,
  conn,
  forgetPeople,
  signedIn,
} from "../moderation/moderation.test-helpers";
import { addDays } from "../reading-plans/plan-schedule";
import sharedPlugin from "../shared/shared.plugin";
import { GroupAudience } from "./group-audience";
import { type News, noticeJobs } from "./notices/notice-jobs";

export const told: News[] = [];

const theCheck = () => spyOn(CommentCheck.prototype, "read");

const theJobs = () =>
  (["checkAgain", "checkReport", "tellTeam"] as const).map((job) =>
    spyOn(moderationJobs, job),
  );

export const theCheckAnswers = (
  outcome: CheckResult["outcome"],
  meanwhile: () => Promise<unknown> = async () => {},
) =>
  theCheck().mockImplementation(async (text) => {
    await meanwhile();
    return answering(outcome).check.read(text);
  });

export function useSharedPlans() {
  beforeEach(() => {
    told.length = 0;
    setCommentAudience(new GroupAudience(sharedPlugin.store.cache));
    theCheckAnswers("publish");
    for (const spy of theJobs()) spy.mockResolvedValue(undefined);
    spyOn(noticeJobs, "tell").mockImplementation(async (news) => {
      told.push(news);
    });
  });
  afterEach(async () => {
    theCheck().mockRestore();
    for (const spy of theJobs()) spy.mockRestore();
    spyOn(noticeJobs, "tell").mockRestore();
    setCommentAudience();
    await forgetPeople();
  });
}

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

export const askIfIn = (reader: Friend, code: string) =>
  reader.call("POST", `/plan-groups/invitations/${code}/join`, {
    today: today(),
    only_if_member: true,
  });

export const talking = (host: Friend, on: boolean) =>
  pinFlag(conn(), FEATURE_FLAGS.PLAN_COMMENTS, host.id, on);

export async function together(...names: string[]) {
  const ana = await friend("Ana");
  await agree(ana.id);
  await talking(ana, true);
  const { group, run } = await shared(ana, { start_date: today() });
  const others: { reader: Friend; run: string }[] = [];
  for (const name of names) {
    const reader = await newcomer(name);
    const { body } = await join(reader, group.invite_code);
    others.push({ reader, run: body.run.subscription_id });
  }
  told.length = 0;
  return { group, ana: { reader: ana, run: run.subscription_id }, others };
}

export async function newcomer(name: string) {
  const reader = await friend(name, { plans: false, groups: false });
  await agree(reader.id);
  return reader;
}

export const outOf = (group: string, reader: Friend, removed = false) =>
  conn()
    .updateTable("plan_group_members")
    .set({ left_at: new Date(), removed })
    .where("group_id", "=", group)
    .where("user_id", "=", reader.id)
    .execute();

export const leave = (reader: Friend, group: string, delete_comments = false) =>
  reader.call("POST", `/plan-groups/${group}/leave`, { delete_comments });

export const stop = (reader: Friend, run: string, query = "") =>
  reader.call("DELETE", `/reading-plans/me/${run}?today=${today()}${query}`);

export const catchUp = (reader: Friend, run: string) =>
  reader.call("POST", `/reading-plans/me/${run}/catch-up`, { today: today() });

export async function begunDaysAgo(group: string, days: number) {
  const start_date = inDays(-days);
  await conn()
    .updateTable("plan_groups")
    .set({ start_date })
    .where("id", "=", group)
    .execute();
  await conn()
    .updateTable("user_reading_plans")
    .set({ start_date })
    .where("subscription_id", "in", (eb) =>
      eb
        .selectFrom("plan_group_members")
        .select("subscription_id")
        .where("group_id", "=", group),
    )
    .execute();
}
