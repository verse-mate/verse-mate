import type { Comments } from "database/src/models/public/Comments";
import type { CheckResult } from "../check/comment-check";
import type { Conn } from "../moderation.db";

export type NotPublished = Extract<CheckResult, { outcome: "refuse" | "help" }>;

export async function openCheckedItem(
  conn: Conn,
  comment: Comments,
  { outcome, rule, language }: NotPublished,
): Promise<string> {
  const safety = outcome === "help";
  const { id } = await conn
    .insertInto("moderation_items")
    .values({
      kind: safety ? "help" : "refused",
      subject_id: comment.author_id,
      comment_id: comment.id,
      comment_at: comment.created_at,
      body: comment.body,
      language,
      rule,
      safety,
      urgent: safety || rule === "minors",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}
