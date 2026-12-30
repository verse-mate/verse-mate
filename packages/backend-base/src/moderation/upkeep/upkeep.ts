import type { db } from "../../shared/shared.plugin";
import type { Conn } from "../moderation.db";
import { type ModerationJobs, moderationJobs } from "../moderation.jobs";
import { KEEP_COPIES_MS, WAIT_LIMIT_MS } from "../moderation.rules";
import { TeamNotices } from "../notices/team-notices";

const AT_ONCE = 500;

export class Upkeep {
  private readonly jobs: ModerationJobs;
  private readonly notices: TeamNotices;

  constructor(
    private readonly db: db,
    parts: { jobs?: ModerationJobs; notices?: TeamNotices } = {},
  ) {
    this.jobs = parts.jobs ?? moderationJobs;
    this.notices = parts.notices ?? new TeamNotices(db);
  }

  private get conn() {
    return this.db.getOrCreateConnection();
  }

  async run(now = new Date()): Promise<void> {
    await this.endLongWaits(now);
    await this.eraseCopies(now);
    await this.notices.remind(now);
  }

  private async endLongWaits(now: Date): Promise<void> {
    await this.conn
      .updateTable("comments")
      .set({ state: "unsent" })
      .where("id", "in", (eb) =>
        eb
          .selectFrom("comments")
          .select("id")
          .where("state", "=", "waiting")
          .where("created_at", "<=", new Date(now.getTime() - WAIT_LIMIT_MS))
          .forUpdate()
          .skipLocked(),
      )
      .execute();
    const waiting = await this.conn
      .selectFrom("comments")
      .select("id")
      .where("state", "=", "waiting")
      .orderBy("created_at")
      .limit(AT_ONCE)
      .execute();
    for (const { id } of waiting) await this.jobs.checkAgain(id);
  }

  private async eraseCopies(now: Date): Promise<void> {
    await this.conn.transaction().execute(async (trx) => {
      const old = await holdOld(trx, new Date(now.getTime() - KEEP_COPIES_MS));
      if (old.length === 0) return;
      const ids = old.map(({ id }) => id);
      await deleteWithheld(trx, commentsOf(old));
      await trx
        .deleteFrom("moderation_reports")
        .where("item_id", "in", ids)
        .where("comment_id", "is", null)
        .execute();
      await trx
        .updateTable("moderation_reports")
        .set({ item_id: null, note: null })
        .where("item_id", "in", ids)
        .execute();
      await trx
        .updateTable("hidden_profiles")
        .set({ item_id: null })
        .where("item_id", "in", ids)
        .execute();
      await trx
        .updateTable("moderation_items")
        .set({
          subject_id: null,
          comment_id: null,
          body: null,
          language: null,
          context_ids: [],
          erased_at: now,
        })
        .where("id", "in", ids)
        .execute();
    });
  }
}

type OldItem = {
  id: string;
  subject_id: string | null;
  comment_id: string | null;
};

const commentsOf = (items: OldItem[]) =>
  items.flatMap(({ comment_id }) => comment_id ?? []);

async function holdOld(conn: Conn, decidedBefore: Date): Promise<OldItem[]> {
  const old = conn
    .selectFrom("moderation_items")
    .select(["id", "subject_id", "comment_id"])
    .where("decided_at", "<=", decidedBefore)
    .where("erased_at", "is", null)
    .where("rule", "is distinct from", "minors");
  const found = await old.orderBy("decided_at").limit(AT_ONCE).execute();
  const people = found.flatMap(({ subject_id }) => subject_id ?? []);
  if (people.length === 0) return [];
  const free = await conn
    .selectFrom("user")
    .select("id")
    .where("id", "in", people)
    .forShare()
    .skipLocked()
    .execute();
  const held = new Set(free.map(({ id }) => id));
  const items = found.filter(
    ({ subject_id }) => subject_id !== null && held.has(subject_id),
  );
  if (items.length === 0) return [];
  const comments = commentsOf(items);
  if (comments.length > 0)
    await conn
      .selectFrom("comments")
      .select("id")
      .where("id", "in", comments)
      .orderBy("id")
      .forUpdate()
      .execute();
  return old
    .where(
      "id",
      "in",
      items.map(({ id }) => id),
    )
    .forUpdate()
    .execute();
}

async function deleteWithheld(conn: Conn, comments: string[]): Promise<void> {
  if (comments.length === 0) return;
  await conn
    .deleteFrom("comments")
    .where("id", "in", comments)
    .where((eb) =>
      eb.or([
        eb("state", "=", "help"),
        eb.and([eb("state", "=", "refused"), eb("answered_late", "=", false)]),
      ]),
    )
    .execute();
}
