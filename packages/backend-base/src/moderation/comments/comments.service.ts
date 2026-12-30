import type { Comments } from "database/src/models/public/Comments";
import { NotFoundError } from "../../common/errors";
import type { cache, db } from "../../shared/shared.plugin";
import { type CheckResult, CommentCheck } from "../check/comment-check";
import { openCheckedItem } from "../items/moderation-items";
import { type Conn, holdPeople } from "../moderation.db";
import { InvalidRequest, Refusal } from "../moderation.errors";
import { type ModerationJobs, moderationJobs } from "../moderation.jobs";
import { paceOf } from "../moderation.pace";
import { COMMENT_MAX_LENGTH, TERMS_VERSION } from "../moderation.rules";
import { lengthOf, tidy } from "../moderation.text";
import { type CommentPlace, commentAudience } from "./comment-audience";
import { eraseComments } from "./erase-comments";

export const STATE_AFTER = {
  publish: "published",
  refuse: "refused",
  help: "help",
  wait: "waiting",
} as const;

const keepPace = paceOf("comments", { max: 10, windowSeconds: 10 * 60 });

const noSuchComment = () => new NotFoundError("There is no such comment");

const noSuchConversation = () =>
  new NotFoundError("There is no such conversation");

const termsRequired = () =>
  new Refusal("TERMS_REQUIRED", { version: TERMS_VERSION });

type Check = Pick<CommentCheck, "read">;

export class CommentsService {
  private readonly check: Check;
  private readonly jobs: ModerationJobs;

  constructor(
    private readonly db: db,
    private readonly cache: cache,
    parts: { check?: Check; jobs?: ModerationJobs } = {},
  ) {
    this.check = parts.check ?? new CommentCheck();
    this.jobs = parts.jobs ?? moderationJobs;
  }

  private get conn() {
    return this.db.getOrCreateConnection();
  }

  async agree(userId: string, version: number): Promise<void> {
    if (version !== TERMS_VERSION) throw termsRequired();
    await this.conn
      .insertInto("terms_agreements")
      .values({ user_id: userId, version })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }

  async send(
    authorId: string,
    text: string,
    place: CommentPlace,
  ): Promise<Comments> {
    const body = tidy(text);
    if (!body || lengthOf(body) > COMMENT_MAX_LENGTH)
      throw new InvalidRequest(
        `A comment has 1 to ${COMMENT_MAX_LENGTH} characters`,
      );
    if (!(await commentAudience().canWrite(this.conn, authorId, place)))
      throw noSuchConversation();
    if (!(await this.hasAgreed(authorId))) throw termsRequired();
    if (await isStopped(this.conn, authorId))
      throw new Refusal("COMMENTING_STOPPED");
    await keepPace(this.cache, authorId);

    const result = await this.check.read(body);
    const { comment, itemId } = await this.save(authorId, body, place, result);
    if (itemId) await this.jobs.tellTeam(itemId);
    if (result.outcome === "help") throw new Refusal("COMMENT_HELP");
    if (result.outcome === "refuse" || !comment)
      throw new Refusal("COMMENT_REFUSED");
    if (result.outcome === "wait") await this.jobs.checkAgain(comment.id);
    else await commentAudience().announce(comment.id);
    return comment;
  }

  async remove(authorId: string, commentId: string): Promise<void> {
    await this.conn.transaction().execute(async (trx) => {
      if (!(await holdPeople(trx, authorId))) throw noSuchComment();
      const own = await trx
        .selectFrom("comments")
        .select("id")
        .where("id", "=", commentId)
        .where("author_id", "=", authorId)
        .forUpdate()
        .executeTakeFirst();
      if (!own) throw noSuchComment();
      await eraseComments(trx, [own]);
    });
  }

  async helpToShow(userId: string): Promise<string[]> {
    const rows = await this.lateHelp(userId).select("id").execute();
    return rows.map(({ id }) => id);
  }

  async helpShown(userId: string, commentId: string): Promise<void> {
    await this.conn
      .updateTable("comments")
      .set({ answer_seen_at: new Date() })
      .where("id", "=", commentId)
      .where("id", "in", this.lateHelp(userId).select("id"))
      .execute();
  }

  private lateHelp(userId: string) {
    return this.conn
      .selectFrom("comments")
      .where("author_id", "=", userId)
      .where("state", "=", "help")
      .where("answered_late", "=", true)
      .where("answer_seen_at", "is", null);
  }

  private save(
    authorId: string,
    body: string,
    place: CommentPlace,
    result: CheckResult,
  ): Promise<{ comment?: Comments; itemId?: string }> {
    return this.conn.transaction().execute(async (trx) => {
      if (!(await holdPeople(trx, authorId))) throw noSuchConversation();
      const { outcome } = result;
      const published = outcome === "publish";
      if (!(await commentAudience().canWrite(trx, authorId, place))) {
        if (outcome !== "refuse" && outcome !== "help")
          throw noSuchConversation();
        const words = { author_id: authorId, body };
        return { itemId: await openCheckedItem(trx, words, result) };
      }
      if (published && (await isStopped(trx, authorId)))
        throw new Refusal("COMMENTING_STOPPED");
      const comment = await trx
        .insertInto("comments")
        .values({
          ...place,
          author_id: authorId,
          body,
          state: STATE_AFTER[outcome],
          published_at: published ? new Date() : null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const itemId =
        outcome === "refuse" || outcome === "help"
          ? await openCheckedItem(trx, comment, result)
          : undefined;
      return { comment, itemId };
    });
  }

  private async hasAgreed(userId: string): Promise<boolean> {
    const agreement = await this.conn
      .selectFrom("terms_agreements")
      .select("version")
      .where("user_id", "=", userId)
      .where("version", ">=", TERMS_VERSION)
      .executeTakeFirst();
    return agreement !== undefined;
  }
}

export async function isStopped(conn: Conn, userId: string): Promise<boolean> {
  const stop = await conn
    .selectFrom("comment_stops")
    .select("id")
    .where("user_id", "=", userId)
    .where("ended_at", "is", null)
    .executeTakeFirst();
  return stop !== undefined;
}
