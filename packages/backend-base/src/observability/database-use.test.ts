import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  type DatabaseUse,
  databaseUse,
  openDatabase,
  poolState,
  sql,
} from "database";
import { getCleanConnectionString } from "database/src/utils/ssl-config";
import { Pool } from "pg";

const HOLD_MS = 200;

const nothing = (): DatabaseUse => ({ queries: 0, queryMs: 0, waitMs: 0 });

const measure = async (work: () => Promise<unknown>) => {
  const use = nothing();
  await databaseUse.run(use, work);
  return use;
};

describe("what a request spends in the database", () => {
  let pool: Pool;
  let connection: ReturnType<typeof openDatabase>;

  beforeAll(() => {
    pool = new Pool({ connectionString: getCleanConnectionString(), max: 1 });
    connection = openDatabase(pool);
  });

  afterAll(() => connection.destroy());

  const pause = (seconds: number) =>
    sql`SELECT pg_sleep(${seconds}::float8)`.execute(connection);

  it("counts each query and its time", async () => {
    const use = await measure(async () => {
      await pause(0.05);
      await pause(0.05);
    });
    expect(use.queries).toBe(2);
    expect(use.queryMs).toBeGreaterThanOrEqual(95);
  });

  it("counts a query that fails", async () => {
    const use = await measure(() =>
      sql`SELECT * FROM no_such_table`.execute(connection).catch(() => {}),
    );
    expect(use.queries).toBe(1);
  });

  it("counts the wait for a connection apart from the query, and shows who waits", async () => {
    const held = await pool.connect();
    const waiting = measure(() => pause(0));
    await Bun.sleep(HOLD_MS);
    expect(poolState(pool)).toEqual({ open: 1, idle: 0, waiting: 1 });
    held.release();
    const use = await waiting;
    expect(use.waitMs).toBeGreaterThanOrEqual(HOLD_MS - 5);
    expect(use.queryMs).toBeLessThan(HOLD_MS / 2);
    expect(poolState(pool)).toEqual({ open: 1, idle: 1, waiting: 0 });
  });

  it("keeps parallel requests apart", async () => {
    const [one, three] = await Promise.all([
      measure(() => pause(0)),
      measure(async () => {
        await pause(0);
        await pause(0);
        await pause(0);
      }),
    ]);
    expect(one.queries).toBe(1);
    expect(three.queries).toBe(3);
  });

  it("runs a query outside any request", async () => {
    expect((await sql`SELECT 1 AS one`.execute(connection)).rows).toEqual([
      { one: 1 },
    ]);
  });
});
