import { sql } from "database";
import type { Conn } from "../shared/shared.plugin";

export const lockReader = (trx: Conn, userId: string) =>
  sql`SELECT pg_advisory_xact_lock(hashtextextended(${`user_reading_plans:${userId}`}, 0))`.execute(
    trx,
  );
