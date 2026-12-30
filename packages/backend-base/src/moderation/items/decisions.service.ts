import type { Comments } from "database/src/models/public/Comments";
import { NotFoundError } from "../../common/errors";
import type { db } from "../../shared/shared.plugin";
import { commentAudience } from "../comments/comment-audience";
import type { Conn } from "../moderation.db";
import { InvalidRequest } from "../moderation.errors";
import { type Decision, STOP_REASON_MAX_LENGTH } from "../moderation.rules";
import { lengthOf, tidy } from "../moderation.text";
import { countWaiting, decidedItems, waitingItems } from "./item-list";
import { type ItemView, viewItem } from "./item-view";
import { lockItem } from "./moderation-items";

const STOPPING: Decision[] = ["keep_refused", "remove", "hide"];

export interface DecisionRequest {
  state: string;
  decision: Decision;
  wrote?: boolean;
  stop_reason?: string;
}

const gone = () => new NotFoundError("This item no longer exists");

export class DecisionsService {
  constructor(private readonly db: db) {}

  private get conn() {
    return this.db.getOrCreateConnection();
  }

  count = () => countWaiting(this.conn);

  waiting = () => waitingItems(this.conn);

  decided = (query: { search?: string; before?: string }) =>
    decidedItems(this.conn, query);

  async show(itemId: string, staffId: string): Promise<ItemView> {
    const item = await viewItem(this.conn, itemId, staffId);
    if (!item) throw gone();
    return item;
  }

  async decide(
    itemId: string,
    staffId: string,
    request: DecisionRequest,
  ): Promise<{ applied: boolean; item: ItemView }> {
    const { published, ...answer } = await this.take(itemId, staffId, request);
    if (published) await commentAudience().announce(published);
    return answer;
  }

  private take(
    itemId: string,
    staffId: string,
    request: DecisionRequest,
  ): Promise<{ applied: boolean; item: ItemView; published?: string }> {
    return this.conn.transaction().execute(async (trx) => {
      const { comment } = await lockItem(trx, itemId);
      const item = await viewItem(trx, itemId, staffId);
      if (!item) throw gone();
      if (item.state !== request.state) return { applied: false, item };
      const { decision } = request;
      const stopReason = checked(item, request);
      const at = new Date();
      await takeEffect(trx, { itemId, staffId, item, decision, comment, at });
      if (stopReason !== null && item.person?.id)
        await stopPerson(trx, item.person.id, staffId, stopReason);
      await trx
        .insertInto("moderation_decisions")
        .values({
          item_id: itemId,
          decision,
          wrote: item.asks_wrote ? request.wrote : null,
          stopped: stopReason !== null,
          decided_by: staffId,
          decided_at: at,
        })
        .execute();
      await trx
        .updateTable("moderation_items")
        .set({ decided_at: at })
        .where("id", "=", itemId)
        .execute();
      const decided = await viewItem(trx, itemId, staffId);
      const published =
        decision === "publish" && comment?.state !== "published"
          ? comment?.id
          : undefined;
      return { applied: true, item: decided ?? item, published };
    });
  }
}

function checked(
  item: ItemView,
  { decision, wrote, stop_reason }: DecisionRequest,
): string | null {
  if (!item.choices.includes(decision))
    throw new InvalidRequest("This decision cannot be made on this item");
  if (item.asks_wrote && wrote === undefined)
    throw new InvalidRequest("Say whether someone wrote to the person");
  if (stop_reason === undefined) return null;
  if (!item.can_stop || !STOPPING.includes(decision))
    throw new InvalidRequest(
      "The person cannot be stopped from commenting here",
    );
  const reason = tidy(stop_reason);
  if (!reason || lengthOf(reason) > STOP_REASON_MAX_LENGTH)
    throw new InvalidRequest(
      `A reason to stop someone has 1 to ${STOP_REASON_MAX_LENGTH} characters`,
    );
  return reason;
}

async function takeEffect(
  conn: Conn,
  {
    itemId,
    staffId,
    item,
    decision,
    comment,
    at,
  }: {
    itemId: string;
    staffId: string;
    item: ItemView;
    decision: Decision;
    comment?: Comments;
    at: Date;
  },
): Promise<void> {
  const show = (dated: Date | null) => ({
    state: "published",
    published_at: dated,
    approved_at: at,
  });
  const set = (values: Partial<Comments>) =>
    comment &&
    conn
      .updateTable("comments")
      .set(values)
      .where("id", "=", comment.id)
      .execute();

  switch (decision) {
    case "publish":
      await set(
        show(comment?.state === "published" ? comment.published_at : at),
      );
      return;
    case "keep":
      await set(show(comment?.published_at ?? at));
      return;
    case "keep_refused":
      if (comment?.state !== "published") return;
      await set({ state: "removed", approved_at: null });
      return;
    case "remove":
      await set({ state: "removed", approved_at: null });
      return;
    case "hide":
      if (!item.person?.id || item.person.hidden) return;
      await conn
        .insertInto("hidden_profiles")
        .values({
          user_id: item.person.id,
          item_id: itemId,
          hidden_by: staffId,
        })
        .execute();
      return;
    case "no_action":
      await conn
        .updateTable("hidden_profiles")
        .set({ ended_by: staffId, ended_at: at })
        .where("item_id", "=", itemId)
        .where("ended_at", "is", null)
        .execute();
      return;
    case "answered":
      return;
  }
}

async function stopPerson(
  conn: Conn,
  personId: string,
  staffId: string,
  reason: string,
): Promise<void> {
  await conn
    .insertInto("comment_stops")
    .values({ user_id: personId, stopped_by: staffId, reason })
    .execute();
  await conn
    .updateTable("comments")
    .set({ state: "unsent" })
    .where("author_id", "=", personId)
    .where("state", "=", "waiting")
    .execute();
}
