import { NotFoundError } from "../common/errors";
import { FEATURE_FLAGS } from "../feature-flags/feature-flags.registry";
import type { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import {
  profileHidden,
  publicProfile,
} from "../moderation/people/public-profile";
import { addDays, dayDate } from "../reading-plans/plan-schedule";
import {
  type ReadingPlansService,
  alreadyFollowing,
  card,
  checkToday,
  crossed,
  isDate,
} from "../reading-plans/services/reading-plans.service";
import type { db } from "../shared/shared.plugin";
import { isInviteCode } from "./invite-code";
import {
  type Group,
  MOST_PEOPLE,
  findGroup,
  findGroupByCode,
  groupOfRun,
  holdGroup,
  invitationCloses,
  isMember,
  openGroup,
  replaceCode,
} from "./membership";
import { GroupRefusal } from "./plan-groups.errors";

const FURTHEST_FIRST_DAY = 14;

const noSuchGroup = () => new NotFoundError("Shared plan not found");

function checkFirstDay(startDate: string, today: string) {
  if (
    !isDate(startDate) ||
    startDate < today ||
    startDate > addDays(today, FURTHEST_FIRST_DAY)
  )
    throw new GroupRefusal("START_DATE_OUT_OF_RANGE");
}

export class PlanGroupsService {
  constructor(
    private readonly database: db,
    private readonly flags: Pick<FeatureFlagsService, "isOn">,
    private readonly plans: ReadingPlansService,
  ) {}

  private get conn() {
    return this.database.getOrCreateConnection();
  }

  private get runs() {
    return this.plans.repository;
  }

  private async checkMayShare(userId: string) {
    const [plans, groups] = await Promise.all([
      this.flags.isOn(FEATURE_FLAGS.READING_PLANS, userId),
      this.flags.isOn(FEATURE_FLAGS.PLAN_GROUPS, userId),
    ]);
    if (!plans || !groups) throw new GroupRefusal("FEATURE_DISABLED");
  }

  async start(
    userId: string,
    {
      slug,
      start_date,
      today,
    }: { slug: string; start_date: string; today: string },
  ) {
    checkToday(today);
    await this.checkMayShare(userId);
    checkFirstDay(start_date, today);
    const plan = await this.runs.planBySlug(slug);
    if (!plan) throw new NotFoundError("No reading plan has that name");
    const opened = await this.conn.transaction().execute(async (trx) => {
      await this.runs.lockReader(userId, trx);
      const active = await this.runs.activeRun(userId, plan.plan_id, trx);
      if (active) throw alreadyFollowing(active.subscription_id);
      const run = await this.runs.openRun(trx, {
        user_id: userId,
        plan_id: plan.plan_id,
        start_date,
      });
      const groupId = await openGroup(trx, {
        user_id: userId,
        subscription_id: run.subscriptionId,
        plan_id: plan.plan_id,
        start_date,
      });
      return { ...run, groupId };
    });
    return {
      group: await this.group(userId, opened.groupId, today),
      run: await this.plans.run(userId, opened.subscriptionId, today),
      badges_earned: crossed(
        "plan_started",
        opened.started,
        opened.started + 1,
      ),
    };
  }

  async shareRun(userId: string, subscriptionId: string, today: string) {
    checkToday(today);
    await this.checkMayShare(userId);
    const groupId = await this.conn.transaction().execute(async (trx) => {
      await this.runs.lockReader(userId, trx);
      const run = await this.plans.ownRun(userId, subscriptionId, trx, true);
      const existing = await groupOfRun(trx, subscriptionId);
      if (existing)
        throw new GroupRefusal("ALREADY_SHARED", { group_id: existing });
      this.plans.refuseCompleted(run);
      const plan = await this.runs.planById(run.plan_id);
      if (!plan.is_active)
        throw new NotFoundError("This plan is no longer offered");
      if (today > dayDate(run.start_date, plan.duration_days))
        throw new GroupRefusal("PLAN_OVER");
      return openGroup(trx, {
        user_id: userId,
        subscription_id: subscriptionId,
        plan_id: run.plan_id,
        start_date: run.start_date,
      });
    });
    return this.group(userId, groupId, today);
  }

  async replaceInvitation(userId: string, groupId: string, today: string) {
    checkToday(today);
    await this.conn.transaction().execute(async (trx) => {
      const group = await holdGroup(trx, groupId);
      if (!group || !(await isMember(trx, groupId, userId)))
        throw noSuchGroup();
      if (group.host_id !== userId) throw new GroupRefusal("NOT_THE_HOST");
      const plan = await this.runs.planById(group.plan_id);
      if (today > dayDate(group.start_date, plan.duration_days))
        throw new GroupRefusal("PLAN_OVER");
      await replaceCode(trx, groupId);
    });
    return this.group(userId, groupId, today);
  }

  async group(userId: string, groupId: string, today: string) {
    checkToday(today);
    const group = await findGroup(this.conn, groupId);
    if (!group || !(await isMember(this.conn, groupId, userId)))
      throw noSuchGroup();
    const [plan, people] = await Promise.all([
      this.runs.planById(group.plan_id),
      this.people(group),
    ]);
    const open =
      people.length < MOST_PEOPLE &&
      today <= dayDate(group.start_date, plan.duration_days);
    return {
      id: group.id,
      slug: plan.slug,
      start_date: group.start_date,
      host_id: group.host_id,
      people,
      invite_code: open && group.host_id === userId ? group.invite_code : null,
    };
  }

  async invitation(code: string, now = new Date()) {
    const group = isInviteCode(code)
      ? await findGroupByCode(this.conn, code)
      : undefined;
    const plan = group && (await this.runs.planById(group.plan_id));
    if (
      !group ||
      !plan?.is_active ||
      now >= invitationCloses(group.start_date, plan.duration_days)
    )
      throw new GroupRefusal("INVITE_UNAVAILABLE");
    const people = await this.people(group);
    const host = people.find((person) => person.host);
    return {
      host_first_name: host?.first_name ?? null,
      plan: card(plan),
      start_date: group.start_date,
      people: people.length,
      state:
        people.length < MOST_PEOPLE ? ("open" as const) : ("full" as const),
    };
  }

  private async people(group: Group) {
    const rows = await this.conn
      .selectFrom("plan_group_members")
      .innerJoin("user", "user.id", "plan_group_members.user_id")
      .select(["user.id", "firstName", "lastName", "imageSrc"])
      .select(profileHidden.as("hidden"))
      .where("group_id", "=", group.id)
      .where("left_at", "is", null)
      .orderBy("joined_at")
      .orderBy("user.id")
      .execute();
    return rows.map((row) => ({
      ...publicProfile(row),
      host: row.id === group.host_id,
    }));
  }
}
