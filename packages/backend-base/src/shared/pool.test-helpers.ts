import { db as Database, sql } from "database";
import { getCleanConnectionString } from "database/src/utils/ssl-config";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";

export async function withPoolOf<T>(
  max: number,
  run: (pool: typeof Database) => Promise<T>,
): Promise<T> {
  const probe = `pool-probe-${crypto.randomUUID()}`;
  const kysely = new Kysely<never>({
    dialect: new PostgresDialect({
      pool: new Pool({
        connectionString: getCleanConnectionString(),
        max,
        application_name: probe,
      }),
    }),
  });
  const pool = {
    getOrCreateConnection: () => kysely,
    closeConnection: () => undefined,
  } as unknown as typeof Database;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(pool),
      new Promise<never>((_, reject) => {
        timer = setTimeout(async () => {
          await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ${probe}`.execute(
            Database.getOrCreateConnection(),
          );
          reject(new Error(`pool of ${max} deadlocked`));
        }, 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    void kysely.destroy();
  }
}
