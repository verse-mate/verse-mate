import { NotFoundError } from "../common/errors";
import { FEATURE_FLAGS } from "../feature-flags/feature-flags.registry";
import type { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import { normalizeLanguageCode } from "../lemmas/lemma-language";
import {
  profileHidden,
  profileSeenBy,
} from "../moderation/people/public-profile";
import { addDays, dayDate, dayOn } from "../reading-plans/plan-schedule";
import { lockReader } from "../reading-plans/reader-lock";
import type { ReadingPlansRepository } from "../reading-plans/repository/reading-plans.repository";
import {
  type ReadingPlansService,
  alreadyFollowing,
  card,
  checkToday,
  crossed,
  isDate,
} from "../reading-plans/services/reading-plans.service";
import type { Conn, db } from "../shared/shared.plugin";
import type { GroupComments } from "./group-comments.service";
import { isInviteCode } from "./invite-code";
import { eraseWords, takeOut } from "./leaving";
import {
  type Group,
  MOST_PEOPLE,
  blockedWithAny,
  enter,
  findGroup,
  findGroupByCode,
  groupOfRun,
  holdGroup,
  holdGroupByCode,
  invitationCloses,
  isMember,
  membershipsOf,
  openGroup,
  replaceCode,
  wasIn,
} from "./membership";
import { noticeJobs } from "./notices/notice-jobs";
import { GroupRefusal } from "./plan-groups.errors";

const FURTHEST_FIRST_DAY = 14;
const NEW_ACCOUNT_MS = 24 * 60 * 60 * 1000;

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
    private readonly comments: Pick<GroupComments, "countsFor">,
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
    lang?: string,
  ) {
    checkToday(today);
    await this.checkMayShare(userId);
    checkFirstDay(start_date, today);
    const plan = await this.runs.planBySlug(slug);
    if (!plan) throw new NotFoundError("No reading plan has that name");
    const opened = await this.conn.transaction().execute(async (trx) => {
      await lockReader(trx, userId);
      const active = await this.runs.activeRun(userId, plan.plan_id, trx);
      if (active) throw alreadyFollowing(active.subscription_id);
      const run = await this.openRun(trx, {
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
      run: await this.plans.run(userId, opened.subscriptionId, today, lang),
      badges_earned: opened.badges,
    };
  }

  async shareRun(userId: string, subscriptionId: string, today: string) {
    checkToday(today);
    await this.checkMayShare(userId);
    const groupId = await this.conn.transaction().execute(async (trx) => {
      await lockReader(trx, userId);
      const run = await this.plans.ownRun(userId, subscriptionId, trx, true);
      const existing = await groupOfRun(trx, subscriptionId);
      if (existing)
        throw new GroupRefusal("ALREADY_SHARED", { group_id: existing });
      this.plans.refuseCompleted(run);
      const plan = await this.runs.planById(run.plan_id, trx);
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
      const group = await this.heldByHost(trx, groupId, userId);
      const plan = await this.runs.planById(group.plan_id, trx);
      if (today > dayDate(group.start_date, plan.duration_days))
        throw new GroupRefusal("PLAN_OVER");
      await replaceCode(trx, groupId);
    });
    return this.group(userId, groupId, today);
  }

  async leave(userId: string, groupId: string, deleteComments: boolean) {
    await this.conn.transaction().execute(async (trx) => {
      const group = await holdGroup(trx, groupId);
      if (!group) throw noSuchGroup();
      await lockReader(trx, userId);
      if (await takeOut(trx, group, userId, { deleteComments })) return;
      if (!deleteComments || !(await wasIn(trx, groupId, userId)))
        throw noSuchGroup();
      await eraseWords(trx, { group_id: groupId, author_id: userId });
    });
  }

  async remove(
    hostId: string,
    groupId: string,
    personId: string,
    today: string,
  ) {
    checkToday(today);
    await this.conn.transaction().execute(async (trx) => {
      const group = await this.heldByHost(trx, groupId, hostId);
      await lockReader(trx, personId);
      if (
        personId === hostId ||
        !(await takeOut(trx, group, personId, { removed: true }))
      )
        throw new NotFoundError("There is no such person in this plan");
    });
    return this.group(hostId, groupId, today);
  }

  async removalSeen(userId: string, groupId: string, deleteComments: boolean) {
    await this.conn.transaction().execute(async (trx) => {
      if (!(await holdGroup(trx, groupId))) throw noSuchGroup();
      const { numUpdatedRows } = await trx
        .updateTable("plan_group_members")
        .set({ removal_seen_at: new Date() })
        .where("group_id", "=", groupId)
        .where("user_id", "=", userId)
        .where("removed", "=", true)
        .where("removal_seen_at", "is", null)
        .executeTakeFirst();
      const asksToDelete =
        deleteComments && (await wasIn(trx, groupId, userId));
      if (Number(numUpdatedRows) === 0 && !asksToDelete) throw noSuchGroup();
      if (asksToDelete)
        await eraseWords(trx, { group_id: groupId, author_id: userId });
    });
  }

  private async heldByHost(trx: Conn, groupId: string, userId: string) {
    const group = await holdGroup(trx, groupId);
    if (!group || !(await isMember(trx, groupId, userId))) throw noSuchGroup();
    if (group.host_id !== userId) throw new GroupRefusal("NOT_THE_HOST");
    return group;
  }

  async group(userId: string, groupId: string, today: string) {
    checkToday(today);
    const group = await findGroup(this.conn, groupId);
    if (!group || !(await isMember(this.conn, groupId, userId)))
      throw noSuchGroup();
    const [plan, people, comments] = await Promise.all([
      this.runs.planById(group.plan_id),
      this.people(group, userId),
      this.comments.countsFor(userId, group),
    ]);
    const days = await this.plans.finishedDays(
      plan,
      people.map(({ run }) => run),
    );
    const open =
      people.length < MOST_PEOPLE &&
      today <= dayDate(group.start_date, plan.duration_days);
    return {
      id: group.id,
      slug: plan.slug,
      start_date: group.start_date,
      host_id: group.host_id,
      people: people.map(({ run, ...person }) => ({
        ...person,
        finished_days: days.get(run.subscription_id) ?? [],
      })),
      invite_code: open && group.host_id === userId ? group.invite_code : null,
      comments,
    };
  }

  private async opened(conn: Conn, group: Group | undefined) {
    const plan = group && (await this.runs.planById(group.plan_id, conn));
    if (
      !group ||
      !plan?.is_active ||
      new Date() >= invitationCloses(group.start_date, plan.duration_days)
    )
      throw new GroupRefusal("INVITE_UNAVAILABLE");
    return { group, plan };
  }

  async invitation(code: string, lang?: string) {
    const { group, plan } = await this.opened(
      this.conn,
      isInviteCode(code) ? await findGroupByCode(this.conn, code) : undefined,
    );
    const people = await this.people(group);
    const host = people.find((person) => person.host);
    return {
      host_first_name: host?.first_name ?? null,
      plan: card(await this.runs.inLanguage(plan, normalizeLanguageCode(lang))),
      start_date: group.start_date,
      people: people.length,
      state:
        people.length < MOST_PEOPLE ? ("open" as const) : ("full" as const),
    };
  }

  async join(
    userId: string,
    code: string,
    today: string,
    {
      onlyIfMember = false,
      lang,
    }: { onlyIfMember?: boolean; lang?: string } = {},
  ) {
    checkToday(today);
    const entered = await this.conn.transaction().execute(async (trx) => {
      const { group } = await this.opened(
        trx,
        isInviteCode(code) ? await holdGroupByCode(trx, code) : undefined,
      );
      await lockReader(trx, userId);
      const memberships = await membershipsOf(trx, group.id);
      const past = memberships.find(({ user_id }) => user_id === userId);
      if (past && !past.left_at)
        return {
          groupId: group.id,
          subscriptionId: past.subscription_id,
          joined: false,
          badges: [],
        };

      const people = memberships
        .filter(({ left_at }) => !left_at)
        .map(({ user_id }) => user_id);
      if (people.length >= MOST_PEOPLE) throw new GroupRefusal("GROUP_FULL");
      if (past?.removed || (await blockedWithAny(trx, userId, people)))
        throw new GroupRefusal("INVITE_UNAVAILABLE");

      const dates = {
        start_date: group.start_date,
        counts_from_day: dayOn(group.start_date, today),
      };
      const own = await this.runToMove(
        trx,
        userId,
        group.plan_id,
        past?.subscription_id,
      );
      if (onlyIfMember) throw new GroupRefusal("NOT_A_MEMBER");
      const { subscriptionId, badges } = own
        ? await this.moveRun(trx, own, dates)
        : await this.openRun(trx, {
            user_id: userId,
            plan_id: group.plan_id,
            ...dates,
          });
      await enter(trx, {
        group_id: group.id,
        user_id: userId,
        subscription_id: subscriptionId,
      });
      return { groupId: group.id, subscriptionId, joined: true, badges };
    });
    if (entered.joined)
      await noticeJobs.tell({
        kind: "joined",
        group_id: entered.groupId,
        person_id: userId,
      });
    return {
      group: await this.group(userId, entered.groupId, today),
      run: await this.plans.run(userId, entered.subscriptionId, today, lang),
      badges_earned: entered.badges,
      joined: entered.joined,
      new_account: await this.isNewAccount(userId),
    };
  }

  private async runToMove(
    trx: Conn,
    userId: string,
    planId: number,
    pastRun: string | undefined,
  ) {
    const active = await this.runs.activeRun(userId, planId, trx);
    if (active) {
      const other = await groupOfRun(trx, active.subscription_id);
      if (other)
        throw new GroupRefusal("IN_ANOTHER_GROUP", { group_id: other });
      return active.subscription_id;
    }
    const past = pastRun && (await this.runs.run(userId, pastRun, trx));
    if (!past || past.status !== "completed") return undefined;
    return (await groupOfRun(trx, pastRun)) ? undefined : pastRun;
  }

  private async moveRun(
    trx: Conn,
    subscriptionId: string,
    dates: { start_date: string; counts_from_day: number },
  ) {
    await trx
      .updateTable("user_reading_plans")
      .set(dates)
      .where("subscription_id", "=", subscriptionId)
      .execute();
    return { subscriptionId, badges: [] };
  }

  private async openRun(
    trx: Conn,
    run: Parameters<ReadingPlansRepository["openRun"]>[1],
  ) {
    const { subscriptionId, started } = await this.runs.openRun(trx, run);
    return {
      subscriptionId,
      badges: crossed("plan_started", started, started + 1),
    };
  }

  private async isNewAccount(userId: string) {
    const { createdAt } = await this.conn
      .selectFrom("user")
      .select("createdAt")
      .where("id", "=", userId)
      .executeTakeFirstOrThrow();
    return Date.now() - createdAt.getTime() < NEW_ACCOUNT_MS;
  }

  private async people(group: Group, viewerId?: string) {
    const rows = await this.conn
      .selectFrom("plan_group_members")
      .innerJoin("user", "user.id", "plan_group_members.user_id")
      .innerJoin(
        "user_reading_plans",
        "user_reading_plans.subscription_id",
        "plan_group_members.subscription_id",
      )
      .select(["user.id", "firstName", "lastName", "imageSrc"])
      .select(["user_reading_plans.subscription_id", "status"])
      .select(profileHidden.as("hidden"))
      .where("group_id", "=", group.id)
      .where("left_at", "is", null)
      .orderBy("joined_at")
      .orderBy("user.id")
      .execute();
    return rows.map((row) => ({
      ...profileSeenBy(viewerId, row),
      host: row.id === group.host_id,
      run: { subscription_id: row.subscription_id, status: row.status },
    }));
  }
}
