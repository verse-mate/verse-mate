import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { openDatabase, poolState, sql } from "database";
import { getCleanConnectionString } from "database/src/utils/ssl-config";
import { Pool } from "pg";
import { type RuntimeRecord, type RuntimeState, watchRuntime } from "./runtime";

const quiet = (): RuntimeState => ({
  in_flight: 0,
  db_open: 0,
  db_in_use: 0,
  db_waiting: 0,
});

const watch = (state = quiet) => {
  const seen: RuntimeRecord[] = [];
  const watcher = watchRuntime(state, (record) => seen.push(record));
  return { seen, ...watcher };
};

let stop = () => {};
afterEach(() => stop());

describe("the minute record", () => {
  it("shows a pool in use and who waited for it, even once the minute ends quiet", async () => {
    const pool = new Pool({
      connectionString: getCleanConnectionString(),
      max: 1,
    });
    const connection = openDatabase(pool);
    const watcher = watch(() => {
      const { open, idle, waiting } = poolState(pool);
      return {
        in_flight: 0,
        db_open: open,
        db_in_use: open - idle,
        db_waiting: waiting,
      };
    });
    stop = watcher.stop;
    const held = await pool.connect();
    const waiting = [1, 2, 3].map(() => sql`SELECT 1`.execute(connection));
    await Bun.sleep(1_100);
    held.release();
    await Promise.all(waiting);
    watcher.report();
    watcher.report();
    expect(watcher.seen).toMatchObject([
      { db_open: 1, db_in_use: 1, db_waiting: 3 },
      { db_open: 1, db_in_use: 0, db_waiting: 0 },
    ]);
    await connection.destroy();
  });

  it("shows how long one computation kept the process from answering, in that minute only", async () => {
    const watcher = watch();
    stop = watcher.stop;
    await Bun.sleep(50);
    const until = performance.now() + 2_000;
    while (performance.now() < until);
    await Bun.sleep(50);
    watcher.report();
    await Bun.sleep(50);
    watcher.report();
    const [{ loop_block_ms, rss_mb }, next] = watcher.seen;
    expect(loop_block_ms).toBeGreaterThan(1_900);
    expect(loop_block_ms).toBeLessThan(3_500);
    expect(next.loop_block_ms).toBeLessThan(1_000);
    expect(rss_mb).toBeGreaterThan(10);
  });

  it("does not keep a process open", () => {
    const run = spawnSync(
      process.execPath,
      [
        "-e",
        `import { watchRuntime } from ${JSON.stringify(join(import.meta.dir, "runtime.ts"))}; watchRuntime(() => ({}), () => {});`,
      ],
      { timeout: 5_000 },
    );
    expect(run.status).toBe(0);
  });
});
