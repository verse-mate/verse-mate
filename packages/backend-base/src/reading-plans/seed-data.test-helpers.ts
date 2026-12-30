import shared from "../shared/shared.plugin";

const conn = shared.store.db.getOrCreateConnection();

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
