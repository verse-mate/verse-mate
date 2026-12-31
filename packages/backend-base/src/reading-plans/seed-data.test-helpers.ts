import { sql } from "kysely";
import shared from "../shared/shared.plugin";

const conn = shared.store.db.getOrCreateConnection();
type Conn = typeof conn;

export async function verseCounts() {
  const rows = await conn
    .selectFrom("chapters")
    .innerJoin("verses", "verses.chapter_id", "chapters.chapter_id")
    .select(["chapters.book_id", "chapters.chapter_number"])
    .select((eb) => eb.fn.max("verses.verse_number").as("last_verse"))
    .groupBy(["chapters.book_id", "chapters.chapter_number"])
    .execute();
  return new Map(
    rows.map((row) => [
      `${row.book_id}:${row.chapter_number}`,
      Number(row.last_verse),
    ]),
  );
}

export async function bookIds() {
  const rows = await conn
    .selectFrom("books")
    .select(["book_id", "name"])
    .execute();
  return new Map(rows.map((row) => [row.name, row.book_id]));
}

const TEXT_TABLES = [
  "reading_plan_texts",
  "reading_plan_day_texts",
  "reading_plan_shelf_texts",
] as const;

export const textsIn = (on: Conn, language: string) =>
  Promise.all([
    on
      .selectFrom("reading_plan_texts")
      .selectAll()
      .where("language_code", "=", language)
      .orderBy(sql`1, 2`)
      .execute(),
    on
      .selectFrom("reading_plan_day_texts")
      .selectAll()
      .where("language_code", "=", language)
      .orderBy(sql`1, 2`)
      .execute(),
    on
      .selectFrom("reading_plan_shelf_texts")
      .selectAll()
      .where("language_code", "=", language)
      .orderBy(sql`1, 2`)
      .execute(),
  ]);

export async function withoutTextsIn(
  language: string,
  work: () => Promise<void>,
) {
  const current = shared.store.db.getOrCreateConnection();
  const [plans, days, shelves] = await textsIn(current, language);
  await current.transaction().execute(async (trx) => {
    for (const table of TEXT_TABLES)
      await trx
        .deleteFrom(table)
        .where("language_code", "=", language)
        .execute();
  });
  try {
    await work();
  } finally {
    await current.transaction().execute(async (trx) => {
      await trx.insertInto("reading_plan_texts").values(plans).execute();
      await trx.insertInto("reading_plan_day_texts").values(days).execute();
      await trx
        .insertInto("reading_plan_shelf_texts")
        .values(shelves)
        .execute();
    });
  }
}
