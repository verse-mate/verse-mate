import { afterAll, expect, it } from "bun:test";
import path from "node:path";

const SOURCE = path.join(import.meta.dir, "..");
const EXIT_LIMIT_MS = 15_000;

const silent = Bun.serve({
  port: 0,
  fetch: () => new Promise<Response>(() => {}),
});
afterAll(() => silent.stop(true));

const PROCESS = `
  import { Elysia } from "elysia";
  import { poolState, sql } from "database";
  import observability from ${JSON.stringify(`${SOURCE}/observability/observability.plugin`)};
  import shared from ${JSON.stringify(`${SOURCE}/shared/shared.plugin`)};
  const { db } = shared.store;
  const app = new Elysia().use(shared).use(observability).get("/", async () => {
    await sql\`SELECT 1\`.execute(db.getOrCreateConnection());
    return "done";
  }).listen(0);
  const startedAt = performance.now();
  const answer = await (await fetch(app.server.url)).text();
  const ms = performance.now() - startedAt;
  await Bun.sleep(50);
  const open = poolState().open;
  const stoppedAt = performance.now();
  await app.stop();
  while (poolState().open > 0) await Bun.sleep(50);
  const closedAfter = performance.now() - stoppedAt;
  console.log(JSON.stringify({ answer, ms, open, closedAfter }));
  process.exit();
`;

it(
  "answers at once, and closes the database when stopped, though analytics never replies",
  async () => {
    const backend = Bun.spawn(["bun", "-e", PROCESS], {
      cwd: SOURCE,
      env: {
        ...process.env,
        VERSEMATE_ROLE: "api",
        POSTHOG_KEY: "phc_test",
        POSTHOG_HOST: silent.url.origin,
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: EXIT_LIMIT_MS,
    });
    const [code, stdout] = await Promise.all([
      backend.exited,
      new Response(backend.stdout).text(),
    ]);
    const seen = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
    expect(seen).toMatchObject({ answer: "done", open: 1 });
    expect(seen.ms).toBeLessThan(1_000);
    expect(seen.closedAfter).toBeWithin(4_000, 8_000);
    expect(code).toBe(0);
  },
  2 * EXIT_LIMIT_MS,
);
