import type { Comments } from "database/src/models/public/Comments";
import { NotFoundError } from "../../common/errors";
import type { cache, db } from "../../shared/shared.plugin";
import { type CheckResult, CommentCheck } from "../check/comment-check";
import { commentAudience } from "../comments/comment-audience";
import { seenComment } from "../comments/comment-visibility";
import { lockItem } from "../items/moderation-items";
import { type Conn, holdPeople } from "../moderation.db";
import { InvalidRequest } from "../moderation.errors";
import { type ModerationJobs, moderationJobs } from "../moderation.jobs";
import { paceOf } from "../moderation.pace";
import {
  CONTEXT_COMMENTS,
  type CommentReportReason,
  NOTE_MAX_LENGTH,
  type PersonReportReason,
  WAIT_LIMIT_MS,
} from "../moderation.rules";
import { lengthOf, tidy } from "../moderation.text";

const keepPace = paceOf("reports", { max: 20, windowSeconds: 24 * 60 * 60 });

const noteOf = (text = "") => {
  const note = tidy(text);
  if (lengthOf(note) > NOTE_MAX_LENGTH)
    throw new InvalidRequest(
      `A note has at most ${NOTE_MAX_LENGTH} characters`,
    );
  return note || null;
};

export class ReportsService {
  private readonly check: Pick<CommentCheck, "read">;
  private readonly jobs: ModerationJobs;

  constructor(
    private readonly db: db,
    private readonly cache: cache,
    parts: { check?: Pick<CommentCheck, "read">; jobs?: ModerationJobs } = {},
  ) {
    this.check = parts.check ?? new CommentCheck();
    this.jobs = parts.jobs ?? moderationJobs;
  }

  private get conn() {
    return this.db.getOrCreateConnection();
  }

  async reportComment(
    reporterId: string,
    commentId: string,
    { reason, note: text }: { reason: CommentReportReason; note?: string },
  ): Promise<void> {
    const note = noteOf(text);
    if (await alreadyReported(this.conn, reporterId, commentId)) return;
    const comment = await seenComment(this.conn, reporterId, commentId);
    if (!comment || comment.author_id === reporterId) throw noSuchComment();
    await keepPace(this.cache, reporterId);
    const before = await commentAudience().before(
      this.conn,
      comment,
      CONTEXT_COMMENTS,
    );

    const next = await this.conn.transaction().execute(async (trx) => {
      if (!(await holdPeople(trx, comment.author_id, reporterId)))
        throw noSuchComment();
      const held = await trx
        .selectFrom("comments")
        .select("id")
        .where("id", "=", commentId)
        .where("state", "=", "published")
        .forUpdate()
        .executeTakeFirst();
      if (!held) throw noSuchComment();
      if (await alreadyReported(trx, reporterId, commentId)) return null;
      const { id, isNew, safety } = await itemOn(trx, comment, before);
      await trx
        .insertInto("moderation_reports")
        .values({
          item_id: id,
          comment_id: commentId,
          subject_id: comment.author_id,
          reporter_id: reporterId,
          reason,
          note,
        })
        .execute();
      if (reason === "worried")
        await trx
          .updateTable("moderation_items")
          .set({
            safety: true,
            urgent: true,
            ...(safety ? {} : urgentFromNow()),
          })
          .where("id", "=", id)
          .execute();
      if (isNew) return () => this.jobs.checkReport(id);
      if (reason === "worried" && !safety) return () => this.jobs.tellTeam(id);
      return null;
    });
    await next?.();
  }

  async reportPerson(
    reporterId: string,
    personId: string,
    { reason, note: text }: { reason: PersonReportReason; note?: string },
  ): Promise<void> {
    const note = noteOf(text);
    if (
      reporterId === personId ||
      !(await commentAudience().canSeePerson(this.conn, reporterId, personId))
    )
      throw noSuchPerson();
    await keepPace(this.cache, reporterId);

    const opened = await this.conn.transaction().execute(async (trx) => {
      const held = await trx
        .selectFrom("user")
        .select("id")
        .where("id", "=", personId)
        .forNoKeyUpdate()
        .executeTakeFirst();
      if (!held) throw noSuchPerson();
      const { id, isNew } = await itemAbout(trx, personId);
      await trx
        .insertInto("moderation_reports")
        .values({
          item_id: id,
          subject_id: personId,
          reporter_id: reporterId,
          reason,
          note,
        })
        .onConflict((oc) => oc.doNothing())
        .execute();
      return isNew ? id : null;
    });
    if (opened) await this.jobs.tellTeam(opened);
  }

  async checkReported(
    itemId: string,
    told = false,
  ): Promise<"settled" | "still waiting"> {
    const item = await this.conn
      .selectFrom("moderation_items")
      .select(["body", "context_ids", "urgent", "opened_at"])
      .where("id", "=", itemId)
      .where("decided_at", "is", null)
      .executeTakeFirst();
    if (!item) return "settled";
    const answer = await this.check.read(
      item.body ?? "",
      await this.wordsOf(item.context_ids),
    );
    const open = await this.apply(itemId, answer);
    if (!open) return "settled";
    if (!told || (open.urgent && !item.urgent))
      await this.jobs.tellTeam(itemId);
    const waited = Date.now() - item.opened_at.getTime();
    return answer.outcome === "wait" && waited < WAIT_LIMIT_MS
      ? "still waiting"
      : "settled";
  }

  private async wordsOf(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.conn
      .selectFrom("comments")
      .select(["id", "body"])
      .where("id", "in", ids)
      .execute();
    const words = new Map(rows.map(({ id, body }) => [id, body]));
    return ids.flatMap((id) => words.get(id) ?? []);
  }

  private apply(
    itemId: string,
    answer: CheckResult,
  ): Promise<{ urgent: boolean } | null> {
    return this.conn.transaction().execute(async (trx) => {
      const { comment, open } = await lockItem(trx, itemId);
      if (!open) return null;
      if (answer.outcome === "wait") return { urgent: open.urgent };
      const found = answer.outcome === "publish" ? null : answer.rule;
      const rule = open.rule === "minors" ? "minors" : found ?? open.rule;
      const safety = open.safety || answer.outcome === "help";
      const urgent = safety || rule === "minors";
      const hide =
        answer.outcome === "refuse" &&
        comment?.state === "published" &&
        comment.approved_at === null;
      await trx
        .updateTable("moderation_items")
        .set({
          rule,
          safety,
          urgent,
          language: answer.language,
          hidden_by_check: hide || open.hidden_by_check,
          ...(urgent && !open.urgent ? urgentFromNow() : {}),
        })
        .where("id", "=", itemId)
        .execute();
      if (hide)
        await trx
          .updateTable("comments")
          .set({ state: "removed" })
          .where("id", "=", comment.id)
          .execute();
      return { urgent };
    });
  }
}

const urgentFromNow = () => ({ urgent_at: new Date(), reminded_at: null });

const noSuchComment = () => new NotFoundError("There is no such comment");
const noSuchPerson = () => new NotFoundError("There is no such person");

async function alreadyReported(
  conn: Conn,
  reporterId: string,
  commentId: string,
): Promise<boolean> {
  const report = await conn
    .selectFrom("moderation_reports")
    .select("id")
    .where("comment_id", "=", commentId)
    .where("reporter_id", "=", reporterId)
    .executeTakeFirst();
  return report !== undefined;
}

async function itemOn(conn: Conn, comment: Comments, before: string[]) {
  const open = await conn
    .selectFrom("moderation_items")
    .select(["id", "safety"])
    .where("comment_id", "=", comment.id)
    .where("decided_at", "is", null)
    .executeTakeFirst();
  if (open) return { ...open, isNew: false };
  const { id } = await conn
    .insertInto("moderation_items")
    .values({
      kind: "reported_comment",
      subject_id: comment.author_id,
      comment_id: comment.id,
      comment_at: comment.created_at,
      body: comment.body,
      context_ids: before,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { id, safety: false, isNew: true };
}

async function itemAbout(conn: Conn, personId: string) {
  const open = await conn
    .selectFrom("moderation_items")
    .select("id")
    .where("subject_id", "=", personId)
    .where("kind", "=", "reported_person")
    .where("decided_at", "is", null)
    .executeTakeFirst();
  if (open) return { id: open.id, isNew: false };
  const { id } = await conn
    .insertInto("moderation_items")
    .values({ kind: "reported_person", subject_id: personId })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { id, isNew: true };
}
