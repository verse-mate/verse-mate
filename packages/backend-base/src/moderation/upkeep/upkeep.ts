import type { db } from "../../shared/shared.plugin";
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
      .where("state", "=", "waiting")
      .where("created_at", "<=", new Date(now.getTime() - WAIT_LIMIT_MS))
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
      const old = await trx
        .selectFrom("moderation_items")
        .select("id")
        .where("decided_at", "<=", new Date(now.getTime() - KEEP_COPIES_MS))
        .where("erased_at", "is", null)
        .where("rule", "is distinct from", "minors")
        .limit(AT_ONCE)
        .forUpdate()
        .execute();
      if (old.length === 0) return;
      const ids = old.map(({ id }) => id);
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
