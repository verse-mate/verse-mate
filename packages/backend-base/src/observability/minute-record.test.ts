import {
  afterAll,
  beforeAll,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";
import { sql } from "database";
import { Elysia } from "elysia";
import type { EventMessage } from "posthog-node";
import shared from "../shared/shared.plugin";
import observability from "./observability.plugin";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const REQUESTS_PER_HOUR = 600;
const { posthog } = shared.decorator;
const { db } = shared.store;

const app = new Elysia()
  .use(observability)
  .get("/held", async () => {
    await sql`SELECT pg_sleep(0.6)`.execute(db.getOrCreateConnection());
    return "done";
  })
  .get("/broken", () => {
    throw new Error("broken on purpose");
  });

const sent: EventMessage[] = [];
const spies = [
  spyOn(posthog, "isInitialized").mockReturnValue(true),
  spyOn(posthog, "capture").mockImplementation((event) => {
    sent.push(event);
  }),
];
const minutes = () =>
  sent
    .filter(({ event }) => event === "server_runtime")
    .map(({ properties }) => properties ?? {});

let endMinute: () => void;
let timers: unknown[];
let cleared: ReturnType<typeof spyOn>;

beforeAll(() => {
  const started = spyOn(globalThis, "setInterval");
  cleared = spyOn(globalThis, "clearInterval");
  app.listen(0);
  const at = started.mock.calls.findIndex(([, every]) => every === MINUTE_MS);
  endMinute = started.mock.calls[at][0] as () => void;
  timers = started.mock.results.map(({ value }) => value);
  started.mockRestore();
  setSystemTime(Date.now() + 2 * HOUR_MS);
  endMinute();
  sent.length = 0;
});

afterAll(() => {
  setSystemTime();
  for (const spy of [...spies, cleared]) spy.mockRestore();
});

it("shows the requests in progress and the full pool of the running server, then a quiet one, then those left out, then nothing", async () => {
  const at = (path: string) => fetch(`${app.server?.url.origin}${path}`);
  const poolSize = Number(process.env.PG_POOL_MAX) || 10;
  const answers = Array.from({ length: poolSize + 4 }, () => at("/held"));
  await Bun.sleep(400);
  endMinute();
  await Promise.all(answers);
  await at("/broken");
  endMinute();
  endMinute();
  const [busy, , quiet] = minutes();
  expect(busy).toMatchObject({
    component: "all",
    in_flight: poolSize + 4,
    db_in_use: poolSize,
    db_waiting: 4,
    requests_not_recorded: 0,
    jobs_not_recorded: 0,
  });
  expect(quiet).toMatchObject({ in_flight: 0, db_in_use: 0, db_waiting: 0 });

  const more = 25;
  for (let i = 0; i < REQUESTS_PER_HOUR + more; i += 1)
    await app.handle(new Request("http://localhost/crawled-address"));
  await Bun.sleep(20);
  endMinute();
  const alreadyRecorded = answers.length + 1;
  expect(minutes().at(-1)?.requests_not_recorded).toBe(more + alreadyRecorded);

  await app.stop();
  for (const timer of timers) expect(cleared).toHaveBeenCalledWith(timer);
});
