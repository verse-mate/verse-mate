import type Database from "database/src/models/Database";
import { type Transaction, sql } from "kysely";

export const oneChangeAtATime = (
  trx: Transaction<Database>,
  languageCode: string,
) =>
  sql`SELECT pg_advisory_xact_lock(hashtext('explanations'), hashtext(${languageCode}))`.execute(
    trx,
  );
