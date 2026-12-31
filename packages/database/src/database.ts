import { AsyncLocalStorage } from "node:async_hooks";
import { Kysely, type LogEvent, PostgresDialect } from "kysely";
import { Pool } from "pg";

import type Database from "./models/Database";
import { getCleanConnectionString, getSSLConfig } from "./utils/ssl-config";

export interface DatabaseUse {
  queries: number;
  queryMs: number;
  waitMs: number;
}

export const databaseUse = new AsyncLocalStorage<DatabaseUse>();

const countQuery = ({ queryDurationMillis }: LogEvent) => {
  const use = databaseUse.getStore();
  if (!use) return;
  use.queries += 1;
  use.queryMs += queryDurationMillis;
};

const withTimedWait = (pool: Pool) => ({
  async connect() {
    const use = databaseUse.getStore();
    const askedAt = performance.now();
    try {
      return await pool.connect();
    } finally {
      if (use) use.waitMs += performance.now() - askedAt;
    }
  },
  end: () => pool.end(),
});

export const openDatabase = (pool: Pool) =>
  new Kysely<Database>({
    dialect: new PostgresDialect({ pool: withTimedWait(pool) }),
    log: countQuery,
  });

let connection: Kysely<Database> | undefined;
let sharedPool: Pool | undefined;

export const poolState = (pool = sharedPool) => ({
  open: pool?.totalCount ?? 0,
  idle: pool?.idleCount ?? 0,
  waiting: pool?.waitingCount ?? 0,
});

export const db = {
  getOrCreateConnection(): Omit<Kysely<Database>, "destroy"> {
    if (!connection) {
      sharedPool = new Pool({
        connectionString: getCleanConnectionString(),
        // The managed database allows 25 connections in total and the running
        // backend already holds a pool of these. A long CLI job that opens its
        // own default-sized pool can therefore exhaust the server: four
        // concurrent workers took every remaining slot and died with
        // "remaining connection slots are reserved for roles with the
        // SUPERUSER attribute". Such jobs set `PG_POOL_MAX=2` and share the
        // budget instead.
        max: Number(process.env.PG_POOL_MAX ?? 10),
        ssl: getSSLConfig(),
      });
      connection = openDatabase(sharedPool);
    }

    return connection;
  },
  closeConnection() {
    connection?.destroy();
    connection = undefined;
    sharedPool = undefined;
  },
};
