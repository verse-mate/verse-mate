import { createHash } from "node:crypto";
import { sql } from "database";
import type { Comments } from "database/src/models/public/Comments";
import type { ModerationItems } from "database/src/models/public/ModerationItems";
import { commentAudience } from "../comments/comment-audience";
import type { Conn } from "../moderation.db";
import type { Decision, ItemKind } from "../moderation.rules";

export interface ByStaff {
  by: string | null;
  at: string;
}

export interface MadeDecision extends ByStaff {
  decision: Decision;
  wrote: boolean | null;
  stopped: boolean;
}

export interface Earlier extends ByStaff {
  what: Decision | "allowed" | "shown";
  wrote?: boolean | null;
  stopped?: boolean;
  item_id?: string;
  this_comment?: boolean;
}

export interface ItemPerson {
  id: string | null;
  name: string;
  email: string;
  picture: string | null;
  since: string | null;
  stopped: ByStaff | null;
  hidden: (ByStaff & { from_this_item: boolean }) | null;
}

export interface ItemView {
  id: string;
  state: string;
  kind: ItemKind;
  urgent: boolean;
  covered: boolean;
  opened_at: string;
  sent_at: string | null;
  person: ItemPerson | null;
  about_you: boolean;
  body: string | null;
  language: string | null;
  rule: string | null;
  comment_gone_at: string | null;
  writer_left: boolean;
  published_since: string | null;
  seen_by_others: boolean;
  hidden_by_check: boolean;
  erased_at: string | null;
  reporters: number;
  reports: { reason: string; note: string | null; at: string }[];
  before: { name: string; body: string }[];
  earlier: Earlier[];
  decisions: MadeDecision[];
  choices: Decision[];
  asks_wrote: boolean;
  can_stop: boolean;
}

export const STAFF_NAME = sql<
  string | null
>`nullif(trim(concat(staff."firstName", ' ', staff."lastName")), '')`;

const iso = (at: Date | null) => at?.toISOString() ?? null;

export const coversWords = (rule: string | null) => rule === "minors";

const newestFirst = (a: ByStaff, b: ByStaff) => (a.at < b.at ? 1 : -1);

function choicesOf(kind: ItemKind, canPublish: boolean): Decision[] {
  switch (kind) {
    case "refused":
      return canPublish ? ["keep_refused", "publish"] : ["keep_refused"];
    case "help":
      return ["answered"];
    case "reported_comment":
      return ["remove", "keep"];
    case "reported_person":
      return ["hide", "no_action"];
  }
}

export async function viewItem(
  conn: Conn,
  itemId: string,
  staffId: string,
): Promise<ItemView | null> {
  const item = await conn
    .selectFrom("moderation_items")
    .selectAll()
    .where("id", "=", itemId)
    .executeTakeFirst();
  if (!item) return null;
  const kind = item.kind as ItemKind;
  const comment = item.comment_id
    ? await conn
        .selectFrom("comments")
        .selectAll()
        .where("id", "=", item.comment_id)
        .executeTakeFirst()
    : undefined;
  const writerLeft =
    comment !== undefined &&
    !(await commentAudience().canWrite(conn, comment.author_id, comment));
  const { person, stopId, hiddenId } = await personOf(conn, item);
  const decisions = await decisionsOn(conn, itemId);
  const reports = await reportsOn(conn, itemId);
  const inDanger = item.safety || (await mayBeInDanger(conn, item.subject_id));
  const erased = item.erased_at !== null;
  const aboutYou = item.subject_id === staffId;
  const canDecide = !erased && !aboutYou;

  return {
    id: item.id,
    state: fingerprint([
      decisions[0]?.id,
      reports.map(({ id }) => id),
      item.safety,
      item.rule,
      item.hidden_by_check,
      comment?.id,
      comment?.state,
      writerLeft,
      stopId,
      hiddenId,
      inDanger,
      erased,
    ]),
    kind,
    urgent: item.urgent,
    covered:
      coversWords(item.rule) ||
      reports.some(({ reason }) => reason === "picture"),
    opened_at: item.opened_at.toISOString(),
    sent_at: iso(item.comment_at),
    person,
    about_you: aboutYou,
    body: item.body,
    language: item.language,
    rule: item.rule,
    comment_gone_at: iso(item.comment_gone_at),
    writer_left: writerLeft,
    published_since: await publishedSince(conn, kind, comment),
    seen_by_others: comment?.state === "published",
    hidden_by_check: item.hidden_by_check,
    erased_at: iso(item.erased_at),
    reporters: new Set(reports.map(({ reporter_id }) => reporter_id)).size,
    reports: reports.map(({ reason, note, created_at }) => ({
      reason,
      note,
      at: created_at.toISOString(),
    })),
    before: await conversationBefore(conn, item),
    earlier: await earlierAbout(conn, item),
    decisions: decisions.map(({ id: _id, ...made }) => made),
    choices: canDecide
      ? choicesOf(kind, comment !== undefined && !writerLeft)
      : [],
    asks_wrote: item.safety,
    can_stop: canDecide && person?.id != null && !inDanger && stopId === null,
  };
}

const fingerprint = (seen: unknown[]) =>
  createHash("sha256").update(JSON.stringify(seen)).digest("base64url");

const publishedSince = async (
  conn: Conn,
  kind: ItemKind,
  comment?: Comments,
) =>
  kind === "refused" && comment
    ? iso(await commentAudience().publishedSince(conn, comment))
    : null;

async function personOf(conn: Conn, item: ModerationItems) {
  const { subject_id, kept_name, kept_email } = item;
  if (!subject_id) {
    const person =
      kept_email === null
        ? null
        : {
            id: null,
            name: kept_name ?? "",
            email: kept_email,
            picture: null,
            since: null,
            stopped: null,
            hidden: null,
          };
    return { person, stopId: null, hiddenId: null };
  }
  const user = await conn
    .selectFrom("user")
    .select(["id", "firstName", "lastName", "email", "imageSrc", "createdAt"])
    .where("id", "=", subject_id)
    .executeTakeFirstOrThrow();
  const stop = await conn
    .selectFrom("comment_stops as s")
    .leftJoin("user as staff", "staff.id", "s.stopped_by")
    .select(["s.id", "s.created_at", STAFF_NAME.as("by")])
    .where("s.user_id", "=", subject_id)
    .where("s.ended_at", "is", null)
    .executeTakeFirst();
  const hidden = await conn
    .selectFrom("hidden_profiles as h")
    .leftJoin("user as staff", "staff.id", "h.hidden_by")
    .select(["h.id", "h.item_id", "h.created_at", STAFF_NAME.as("by")])
    .where("h.user_id", "=", subject_id)
    .where("h.ended_at", "is", null)
    .executeTakeFirst();
  const byStaff = (row: { by: string | null; created_at: Date }) => ({
    by: row.by,
    at: row.created_at.toISOString(),
  });
  return {
    person: {
      id: user.id,
      name: `${user.firstName} ${user.lastName}`.trim(),
      email: user.email,
      picture: user.imageSrc,
      since: user.createdAt.toISOString(),
      stopped: stop ? byStaff(stop) : null,
      hidden: hidden
        ? { ...byStaff(hidden), from_this_item: hidden.item_id === item.id }
        : null,
    },
    stopId: stop?.id ?? null,
    hiddenId: hidden?.id ?? null,
  };
}

async function decisionsOn(conn: Conn, itemId: string) {
  const rows = await conn
    .selectFrom("moderation_decisions as d")
    .leftJoin("user as staff", "staff.id", "d.decided_by")
    .select(["d.id", "d.decision", "d.wrote", "d.stopped", "d.decided_at"])
    .select(STAFF_NAME.as("by"))
    .where("d.item_id", "=", itemId)
    .orderBy("d.decided_at", "desc")
    .execute();
  return rows.map(({ id, decision, wrote, stopped, decided_at, by }) => ({
    id,
    decision: decision as Decision,
    wrote,
    stopped,
    by,
    at: decided_at.toISOString(),
  }));
}

const reportsOn = (conn: Conn, itemId: string) =>
  conn
    .selectFrom("moderation_reports")
    .select(["id", "reporter_id", "reason", "note", "created_at"])
    .where("item_id", "=", itemId)
    .orderBy("created_at")
    .orderBy("id")
    .execute();

async function mayBeInDanger(conn: Conn, personId: string | null) {
  if (!personId) return false;
  const waiting = await conn
    .selectFrom("moderation_items")
    .select("id")
    .where("subject_id", "=", personId)
    .where("safety", "=", true)
    .where("decided_at", "is", null)
    .executeTakeFirst();
  return waiting !== undefined;
}

async function conversationBefore(conn: Conn, item: ModerationItems) {
  if (item.context_ids.length === 0) return [];
  const rows = await conn
    .selectFrom("comments")
    .innerJoin("user", "user.id", "comments.author_id")
    .select(["comments.id", "comments.body", "firstName", "lastName"])
    .where("comments.id", "in", item.context_ids)
    .execute();
  const byId = new Map(rows.map((row) => [row.id, row]));
  return item.context_ids.flatMap((id) => {
    const row = byId.get(id);
    return row
      ? { name: `${row.firstName} ${row.lastName}`.trim(), body: row.body }
      : [];
  });
}

async function earlierAbout(
  conn: Conn,
  { id, subject_id, comment_id }: ModerationItems,
): Promise<Earlier[]> {
  if (!subject_id) return [];
  const decisions = await conn
    .selectFrom("moderation_decisions as d")
    .innerJoin("moderation_items as i", "i.id", "d.item_id")
    .leftJoin("user as staff", "staff.id", "d.decided_by")
    .select(["d.item_id", "d.decision", "d.wrote", "d.stopped", "d.decided_at"])
    .select(["i.comment_id", STAFF_NAME.as("by")])
    .where("i.subject_id", "=", subject_id)
    .where("i.id", "!=", id)
    .execute();
  const allowed = await conn
    .selectFrom("comment_stops as s")
    .leftJoin("user as staff", "staff.id", "s.ended_by")
    .select(["s.ended_at", STAFF_NAME.as("by")])
    .where("s.user_id", "=", subject_id)
    .where("s.ended_at", "is not", null)
    .execute();
  const shown = await conn
    .selectFrom("hidden_profiles as h")
    .leftJoin("user as staff", "staff.id", "h.ended_by")
    .select(["h.ended_at", STAFF_NAME.as("by")])
    .where("h.user_id", "=", subject_id)
    .where("h.ended_at", "is not", null)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("moderation_decisions as d")
            .select("d.id")
            .whereRef("d.item_id", "=", "h.item_id")
            .whereRef("d.decided_at", "=", "h.ended_at"),
        ),
      ),
    )
    .execute();
  return [
    ...decisions.map(
      ({ decision, decided_at, comment_id: about, ...made }) => ({
        what: decision as Decision,
        at: decided_at.toISOString(),
        this_comment: about !== null && about === comment_id,
        ...made,
      }),
    ),
    ...allowed.map((lift) => lifted("allowed", lift)),
    ...shown.map((lift) => lifted("shown", lift)),
  ].sort(newestFirst);
}

const lifted = (
  what: "allowed" | "shown",
  { by, ended_at }: { by: string | null; ended_at: Date | null },
): Earlier => ({ what, by, at: (ended_at as Date).toISOString() });
