import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { EventEmitter } from "node:events";
import { faker } from "@faker-js/faker";
import { Queue, Worker } from "bullmq";

import {
  type ExitAfterReport,
  type ReportError,
  WORKER_ERROR_INTERVAL_MS,
  type WatchedWorker,
  failStartup,
  watchProcessErrors,
  watchWorkerErrors,
} from "./background-errors";
import bullmqRedisConnection from "./bullmq-redis";
import shared, {
  type QueueWorkerEntry,
  exitOnFailure,
  startBackgroundOrExit,
  startQueueWorkers,
} from "./shared.plugin";

const JOB_TIMEOUT_MS = 20_000;
const cleanups: (() => Promise<unknown> | unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function silenceConsoleErrors() {
  const silenced = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => silenced.mockRestore());
}

function recorder() {
  const reports: { error: unknown; context: Record<string, unknown> }[] = [];
  const report: ReportError = (error, context) => {
    reports.push({ error, context });
  };
  return { reports, report };
}

function exitRecorder() {
  const steps: string[] = [];
  const deps: ExitAfterReport = {
    report: (_error, context) => {
      steps.push(`report ${context.source}`);
    },
    flush: async () => {
      await Bun.sleep(5);
      steps.push("flush");
    },
    exit: (code) => {
      steps.push(`exit ${code}`);
    },
  };
  return { steps, deps };
}

async function until(condition: () => boolean, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition never held");
    await Bun.sleep(20);
  }
}

function failingQueue(error: Error) {
  const name = `background-errors-${faker.string.uuid()}`;
  const queue = new Queue(name, { connection: bullmqRedisConnection });
  const worker = new Worker(
    name,
    async () => {
      throw error;
    },
    { connection: bullmqRedisConnection, autorun: false },
  );
  cleanups.push(async () => {
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
  });
  return { name, queue, worker };
}

describe("queue workers", () => {
  it(
    "report each failed attempt of a job, marking the last one final",
    async () => {
      const thrown = new Error("the lesson video is gone");
      const { name, queue, worker } = failingQueue(thrown);
      const { reports, report } = recorder();

      await startQueueWorkers([{ name: "Test", worker }], report);
      await queue.add("transcode", {}, { attempts: 2 });
      await until(() => reports.length === 2);

      expect(reports.map((r) => r.error)).toEqual([thrown, thrown]);
      expect(reports.map((r) => r.context)).toEqual([
        {
          source: "queue",
          queue: name,
          job_name: "transcode",
          job_id: expect.any(String),
          attempts_made: 1,
          attempts: 2,
          final: false,
        },
        {
          source: "queue",
          queue: name,
          job_name: "transcode",
          job_id: expect.any(String),
          attempts_made: 2,
          attempts: 2,
          final: true,
        },
      ]);
    },
    JOB_TIMEOUT_MS,
  );

  it("report a worker's own error once a minute per message", () => {
    const { reports, report } = recorder();
    const worker = Object.assign(new EventEmitter(), {
      name: "coach-intake",
    }) as unknown as WatchedWorker & EventEmitter;
    let clock = 0;
    watchWorkerErrors(worker, report, () => clock);

    const down = () => new Error("connect ECONNREFUSED");
    worker.emit("error", down());
    clock = WORKER_ERROR_INTERVAL_MS - 1;
    worker.emit("error", down());
    worker.emit("error", new Error("READONLY"));
    clock = 2 * WORKER_ERROR_INTERVAL_MS;
    worker.emit("error", down());

    expect(reports.map((r) => (r.error as Error).message)).toEqual([
      "connect ECONNREFUSED",
      "READONLY",
      "connect ECONNREFUSED",
    ]);
    expect(reports[0].context).toEqual({
      source: "queue",
      queue: "coach-intake",
    });
  });

  it("report a cron that cannot be registered", async () => {
    silenceConsoleErrors();
    const refused = new Error("cron refused");
    const { reports, report } = recorder();
    const entry: QueueWorkerEntry = {
      name: "Nightly",
      worker: {
        name: "nightly",
        isRunning: () => true,
        run: () => {},
        on: () => {},
      },
      registerCron: async () => {
        throw refused;
      },
    };

    await startQueueWorkers([entry], report);

    expect(reports).toEqual([
      { error: refused, context: { source: "cron", queue: "nightly" } },
    ]);
  });
});

describe("start-up", () => {
  it("reports the failure and flushes before exiting", async () => {
    silenceConsoleErrors();
    const { steps, deps } = exitRecorder();

    await failStartup(new Error("migrations never finished"), deps);

    expect(steps).toEqual(["report startup", "flush", "exit 1"]);
  });

  it("exits even when the reports cannot be sent", async () => {
    silenceConsoleErrors();
    const { posthog } = shared.decorator;
    const unreachable = spyOn(posthog, "disconnect").mockRejectedValue(
      new Error("Timeout while shutting down PostHog"),
    );
    cleanups.push(() => unreachable.mockRestore());
    const { steps, deps } = exitRecorder();

    await failStartup(new Error("migrations never finished"), {
      ...deps,
      flush: exitOnFailure.flush,
    });

    expect(steps).toEqual(["report startup", "exit 1"]);
  });

  it("exits through the report when the background start fails", async () => {
    silenceConsoleErrors();
    const { steps, deps } = exitRecorder();

    await startBackgroundOrExit(
      "worker",
      {
        waitForMigrations: async () => {
          throw new Error("migrations never finished");
        },
        startWorkers: async () => {},
        resumeBatchMonitoring: async () => {},
      },
      deps,
    );

    expect(steps).toEqual(["report startup", "flush", "exit 1"]);
  });
});

describe("the process", () => {
  it("reports an uncaught exception, flushes, then exits 1 once", async () => {
    silenceConsoleErrors();
    const { steps, deps } = exitRecorder();
    cleanups.push(watchProcessErrors(deps));

    process.emit("uncaughtException", new Error("uncaught"));
    process.emit("unhandledRejection", new Error("late"), Promise.resolve());
    await until(() => steps.length === 3);

    expect(steps).toEqual(["report uncaughtException", "flush", "exit 1"]);
  });

  it("reports an unhandled rejection, flushes, then exits 1", async () => {
    silenceConsoleErrors();
    const { steps, deps } = exitRecorder();
    cleanups.push(watchProcessErrors(deps));

    process.emit(
      "unhandledRejection",
      new Error("rejected"),
      Promise.resolve(),
    );
    await until(() => steps.length === 3);

    expect(steps).toEqual(["report unhandledRejection", "flush", "exit 1"]);
  });
});
