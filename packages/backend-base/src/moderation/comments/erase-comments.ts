import type { Conn } from "../moderation.db";

export async function eraseComments(trx: Conn, held: { id: string }[]) {
  if (held.length === 0) return;
  const ids = held.map(({ id }) => id);
  await trx
    .updateTable("moderation_items")
    .set({ comment_gone_at: new Date() })
    .where("comment_id", "in", ids)
    .execute();
  await trx.deleteFrom("comments").where("id", "in", ids).execute();
}
