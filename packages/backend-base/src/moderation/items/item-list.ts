import { sql } from "database";
import type { Conn } from "../moderation.db";
import { InvalidRequest } from "../moderation.errors";
import type { ItemKind } from "../moderation.rules";
import { tidy } from "../moderation.text";
import { type MadeDecision, STAFF_NAME, coversWords } from "./item-view";

export interface ItemRow {
  id: string;
  kind: ItemKind;
  urgent: boolean;
  covered: boolean;
  name: string | null;
  rule: string | null;
  reasons: string[];
  opened_at: string;
  decided_at: string | null;
  erased_at: string | null;
  last: MadeDecision | null;
}

export const DECIDED_PAGE = 50;
const QUEUE_LIMIT = 500;

const rows = (conn: Conn) =>
  conn
    .selectFrom("moderation_items as i")
    .leftJoin("user as u", "u.id", "i.subject_id")
    .leftJoinLateral(
      (eb) =>
        eb
          .selectFrom("moderation_decisions as d")
          .leftJoin("user as staff", "staff.id", "d.decided_by")
          .select(["d.decision", "d.wrote", "d.stopped"])
          .select(["d.decided_at as last_at", STAFF_NAME.as("by")])
          .whereRef("d.item_id", "=", "i.id")
          .orderBy("d.decided_at", "desc")
          .limit(1)
          .as("last"),
      (join) => join.onTrue(),
    )
    .select(["i.id", "i.kind", "i.urgent", "i.rule", "i.opened_at"])
    .select([
      "i.decided_at",
      "i.erased_at",
      "last.decision",
      "last.wrote",
      "last.stopped",
    ])
    .select(["last.last_at", "last.by", nameOf.as("name")])
    .select(
      sql<string[]>`array(
        select r.reason from moderation_reports r where r.item_id = i.id
        group by r.reason order by min(r.created_at)
      )`.as("reasons"),
    );

const nameOf = sql<string | null>`coalesce(
  nullif(trim(concat(u."firstName", ' ', u."lastName")), ''),
  i.kept_name
)`;

type Row = Awaited<ReturnType<ReturnType<typeof rows>["execute"]>>[number];

const asRow = ({ last_at, by, wrote, stopped, ...row }: Row): ItemRow => ({
  id: row.id,
  kind: row.kind as ItemKind,
  urgent: row.urgent,
  covered: coversWords(row.rule) || row.reasons.includes("picture"),
  name: row.name,
  rule: row.rule,
  reasons: row.reasons,
  opened_at: row.opened_at.toISOString(),
  decided_at: row.decided_at?.toISOString() ?? null,
  erased_at: row.erased_at?.toISOString() ?? null,
  last: last_at
    ? {
        decision: row.decision as MadeDecision["decision"],
        wrote,
        stopped: stopped === true,
        by,
        at: last_at.toISOString(),
      }
    : null,
});

export async function waitingItems(conn: Conn): Promise<ItemRow[]> {
  const found = await rows(conn)
    .where("i.decided_at", "is", null)
    .orderBy("i.urgent", "desc")
    .orderBy("i.opened_at")
    .orderBy("i.id")
    .limit(QUEUE_LIMIT)
    .execute();
  return found.map(asRow);
}

export async function countWaiting(
  conn: Conn,
): Promise<{ waiting: number; urgent: number }> {
  const { waiting, urgent } = await conn
    .selectFrom("moderation_items")
    .select(({ fn }) => [
      fn.countAll<string>().as("waiting"),
      fn.countAll<string>().filterWhere("urgent", "=", true).as("urgent"),
    ])
    .where("decided_at", "is", null)
    .executeTakeFirstOrThrow();
  return { waiting: Number(waiting), urgent: Number(urgent) };
}

const containing = (text: string) =>
  `%${text.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;

const isDate = (text: string) => {
  const at = new Date(text);
  return !Number.isNaN(at.getTime()) && at.toISOString() === text;
};

export async function decidedItems(
  conn: Conn,
  { search = "", before = "" }: { search?: string; before?: string },
): Promise<{ items: ItemRow[]; next: string | null }> {
  const text = tidy(search);
  const [at, id] = before.split("_");
  if (before !== "" && !isDate(at))
    throw new InvalidRequest("There is no such page");
  const found = await rows(conn)
    .where("i.decided_at", "is not", null)
    .$if(text !== "", (query) =>
      query.where((eb) =>
        eb.or([
          eb(nameOf, "ilike", containing(text)),
          eb("u.email", "ilike", containing(text)),
          eb("i.kept_email", "ilike", containing(text)),
        ]),
      ),
    )
    .$if(before !== "", (query) =>
      query.where(
        sql<boolean>`(i.decided_at, i.id) < (${at}::timestamptz, ${id}::uuid)`,
      ),
    )
    .orderBy("i.decided_at", "desc")
    .orderBy("i.id", "desc")
    .limit(DECIDED_PAGE + 1)
    .execute();
  const items = found.slice(0, DECIDED_PAGE).map(asRow);
  const last = items[items.length - 1];
  return {
    items,
    next: found.length > DECIDED_PAGE ? `${last.decided_at}_${last.id}` : null,
  };
}
