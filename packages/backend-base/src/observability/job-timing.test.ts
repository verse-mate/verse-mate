import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";
import { EventEmitter } from "node:events";
import { DelayedError, type Job, Queue, Worker } from "bullmq";
import bullmqRedisConnection from "../shared/bullmq-redis";
import shared, { jobLimit, startQueueWorkers } from "../shared/shared.plugin";
import type { JobRecord } from "./job-timing";

const PLANNED_MS = 600;
const RUN_MS = 80;

const { posthog } = shared.decorator;
const open: { close(): Promise<unknown> }[] = [];
let seen: JobRecord[];
let spies: ReturnType<typeof spyOn>[];

beforeEach(() => {
  seen = [];
  spies = [
    spyOn(posthog, "isInitialized").mockReturnValue(true),
    spyOn(posthog, "captureException").mockImplementation(async () => {}),
    spyOn(posthog, "capture").mockImplementation(({ event, properties }) => {
      if (event === "job_run") seen.push(properties as JobRecord);
    }),
  ];
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  await Promise.all(open.splice(0).map((each) => each.close()));
});

async function run(
  work: (attempt: number, job: Job, token?: string) => Promise<unknown>,
  options: { attempts?: number; delay?: number; backoff?: number },
  expected: number,
  copies = 1,
) {
  const name = `job-timing-${crypto.randomUUID()}`;
  const queue = new Queue(name, { connection: bullmqRedisConnection });
  const worker = new Worker(
    name,
    (job, token) => work(job.attemptsMade + 1, job, token),
    {
      connection: bullmqRedisConnection.duplicate({
        maxRetriesPerRequest: null,
      }),
      autorun: false,
    },
  );
  open.push(worker, { close: () => queue.obliterate({ force: true }) }, queue);
  await startQueueWorkers([{ name, worker }], () => {});
  for (let i = 0; i < copies; i += 1)
    await queue.add("private-name", { secret: "private-data" }, options);
  const deadline = Date.now() + 5_000;
  while (seen.length < expected && Date.now() < deadline) await Bun.sleep(20);
  return name;
}

describe("every finished attempt at a job leaves one record", () => {
  it("of its queue, its time and its success, with none of its contents", async () => {
    const name = await run(() => Bun.sleep(RUN_MS), {}, 1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ queue: name, ok: true });
    expect(seen[0].duration_ms).toBeGreaterThanOrEqual(RUN_MS - 5);
    expect(JSON.stringify(seen)).not.toContain("private");
  });

  it("with the time it stood behind another", async () => {
    await run(() => Bun.sleep(PLANNED_MS), {}, 2, 2);
    expect(seen[0].wait_ms).toBeLessThan(PLANNED_MS / 2);
    expect(seen[1].wait_ms).toBeGreaterThan(PLANNED_MS / 2);
  });

  it("without the delay it was given on purpose", async () => {
    await run(async () => {}, { delay: PLANNED_MS }, 1);
    expect(seen[0].wait_ms).toBeLessThan(PLANNED_MS / 2);
  });

  it("of the failure and of the retry that worked, the pause between them not counted", async () => {
    await run(
      async (attempt) => {
        if (attempt === 1) throw new Error("private-reason");
      },
      { attempts: 2, backoff: PLANNED_MS },
      2,
    );
    expect(seen.map(({ ok }) => ok)).toEqual([false, true]);
    expect(seen[1].wait_ms).toBeLessThan(PLANNED_MS / 2);
    expect(JSON.stringify(seen)).not.toContain("private");
  });

  it("with no waiting time when the job postponed itself, since the pause cannot be told from a queue", async () => {
    let postponed = false;
    await run(
      async (_attempt, job, token) => {
        if (postponed) return;
        postponed = true;
        await job.moveToDelayed(Date.now() + PLANNED_MS, token);
        throw new DelayedError();
      },
      {},
      1,
    );
    expect(seen).toMatchObject([{ ok: true }]);
    expect(seen[0].wait_ms).toBeUndefined();
  });
});

describe("a flood of jobs", () => {
  afterEach(() => setSystemTime());

  it("leaves out the successful ones past the hour's limit, counted, and keeps the failed", async () => {
    setSystemTime(Date.now() + 3_600_000);
    jobLimit.takeLeftOut();
    const worker = Object.assign(new EventEmitter(), {
      name: "flooded",
      isRunning: () => false,
      run: () => {},
    });
    await startQueueWorkers([{ name: "Flooded", worker }], () => {});
    const job = {
      opts: {},
      timestamp: Date.now(),
      processedOn: Date.now(),
      attemptsMade: 1,
      attemptsStarted: 1,
    };
    for (let i = 0; i < 80; i += 1) worker.emit("completed", job);
    expect(seen).toHaveLength(75);
    expect(jobLimit.takeLeftOut()).toBe(5);
    worker.emit("failed", job, new Error("broken"));
    expect(seen.slice(75)).toMatchObject([{ queue: "flooded", ok: false }]);
  });
});
