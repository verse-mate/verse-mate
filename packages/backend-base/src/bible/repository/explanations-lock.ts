import type Database from "database/src/models/Database";
import { type Transaction, sql } from "kysely";

export const oneChangeAtATime = (
  trx: Transaction<Database>,
  languageCode: string,
) =>
  sql`SELECT pg_advisory_xact_lock(hashtext('explanations'), hashtext(${languageCode}))`.execute(
    trx,
  );

export async function markTextsChanged(
  trx: Transaction<Database>,
  language_code: string,
) {
  await trx
    .updateTable("explanation_languages")
    .set({ updated_at: sql`clock_timestamp()` })
    .where("language_code", "=", language_code)
    .execute();
}
