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

export async function lockItem(conn: Conn, itemId: string) {
  const found = await conn
    .selectFrom("moderation_items")
    .select(["subject_id", "comment_id"])
    .where("id", "=", itemId)
    .executeTakeFirst();
  if (found?.subject_id)
    await conn
      .selectFrom("user")
      .select("id")
      .where("id", "=", found.subject_id)
      .forNoKeyUpdate()
      .execute();
  const comment = found?.comment_id
    ? await conn
        .selectFrom("comments")
        .selectAll()
        .where("id", "=", found.comment_id)
        .forUpdate()
        .executeTakeFirst()
    : undefined;
  const item = await conn
    .selectFrom("moderation_items")
    .selectAll()
    .where("id", "=", itemId)
    .forUpdate()
    .executeTakeFirst();
  return { comment, item, open: item?.decided_at === null ? item : undefined };
}
