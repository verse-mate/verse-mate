import { sql } from "database";
import type { Comments } from "database/src/models/public/Comments";
import type { CheckResult } from "../check/comment-check";
import type { Conn } from "../moderation.db";

export type NotPublished = Extract<CheckResult, { outcome: "refuse" | "help" }>;

export async function openCheckedItem(
  conn: Conn,
  comment: Pick<Comments, "author_id" | "body"> & Partial<Comments>,
  { outcome, rule, language }: NotPublished,
): Promise<string> {
  const safety = outcome === "help";
  const urgent = safety || rule === "minors";
  const now = new Date();
  const { id } = await conn
    .insertInto("moderation_items")
    .values({
      kind: safety ? "help" : "refused",
      subject_id: comment.author_id,
      comment_id: comment.id ?? null,
      comment_at: comment.created_at ?? now,
      comment_gone_at: comment.id ? null : now,
      body: comment.body,
      language,
      rule,
      safety,
      urgent,
      urgent_at: urgent ? now : null,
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

export async function keepItemsAboutMinors(
  conn: Conn,
  person: { id: string; name: string; email: string },
): Promise<void> {
  const kept = await conn
    .updateTable("moderation_items")
    .set({
      subject_id: null,
      comment_id: null,
      comment_gone_at: sql`coalesce(comment_gone_at, now())`,
      kept_name: person.name,
      kept_email: person.email,
    })
    .where("subject_id", "=", person.id)
    .where("rule", "=", "minors")
    .returning("id")
    .execute();
  if (kept.length === 0) return;
  await conn
    .updateTable("moderation_reports")
    .set({ subject_id: null, comment_id: null })
    .where(
      "item_id",
      "in",
      kept.map(({ id }) => id),
    )
    .execute();
}
