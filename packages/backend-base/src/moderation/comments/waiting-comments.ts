import type { Comments } from "database/src/models/public/Comments";
import type { db } from "../../shared/shared.plugin";
import { type CheckResult, CommentCheck } from "../check/comment-check";
import { openCheckedItem } from "../items/moderation-items";
import { type Conn, holdPeople } from "../moderation.db";
import { type ModerationJobs, moderationJobs } from "../moderation.jobs";
import { WAIT_LIMIT_MS } from "../moderation.rules";
import { commentAudience } from "./comment-audience";
import { STATE_AFTER, isStopped } from "./comments.service";

type Answer = Exclude<CheckResult, { outcome: "wait" }>;

export class WaitingComments {
  private readonly check: Pick<CommentCheck, "read">;
  private readonly jobs: ModerationJobs;

  constructor(
    private readonly db: db,
    parts: { check?: Pick<CommentCheck, "read">; jobs?: ModerationJobs } = {},
  ) {
    this.check = parts.check ?? new CommentCheck();
    this.jobs = parts.jobs ?? moderationJobs;
  }

  private get conn() {
    return this.db.getOrCreateConnection();
  }

  async checkAgain(commentId: string): Promise<"settled" | "still waiting"> {
    const comment = await this.conn
      .selectFrom("comments")
      .selectAll()
      .where("id", "=", commentId)
      .where("state", "=", "waiting")
      .executeTakeFirst();
    if (!comment) return "settled";
    if (isTooOld(comment) || !(await mayPublish(this.conn, comment))) {
      await this.giveUp(commentId);
      return "settled";
    }
    const answer = await this.check.read(comment.body);
    if (answer.outcome === "wait") return "still waiting";
    const { itemId, published } = await this.settle(comment, answer);
    if (itemId) await this.jobs.tellTeam(itemId);
    if (published) await commentAudience().announce(commentId);
    return "settled";
  }

  private async giveUp(commentId: string): Promise<void> {
    await this.conn
      .updateTable("comments")
      .set({ state: "unsent" })
      .where("id", "=", commentId)
      .where("state", "=", "waiting")
      .execute();
  }

  private settle(
    comment: Comments,
    answer: Answer,
  ): Promise<{ itemId?: string; published?: boolean }> {
    return this.conn.transaction().execute(async (trx) => {
      await holdPeople(trx, comment.author_id);
      const held = await trx
        .selectFrom("comments")
        .select("id")
        .where("id", "=", comment.id)
        .where("state", "=", "waiting")
        .forUpdate()
        .executeTakeFirst();
      if (!held) return {};
      const publish = answer.outcome === "publish";
      const allowed = !publish || (await mayPublish(trx, comment));
      await trx
        .updateTable("comments")
        .set({
          state: allowed ? STATE_AFTER[answer.outcome] : "unsent",
          answered_late: true,
          published_at: publish && allowed ? new Date() : null,
        })
        .where("id", "=", comment.id)
        .execute();
      return answer.outcome === "publish"
        ? { published: allowed }
        : { itemId: await openCheckedItem(trx, comment, answer) };
    });
  }
}

const isTooOld = ({ created_at }: Comments) =>
  Date.now() - created_at.getTime() >= WAIT_LIMIT_MS;

const mayPublish = async (conn: Conn, comment: Comments) =>
  !(await isStopped(conn, comment.author_id)) &&
  (await commentAudience().canWrite(conn, comment.author_id, comment));
