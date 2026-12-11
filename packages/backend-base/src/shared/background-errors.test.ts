import { afterEach, describe, expect, it, mock } from "bun:test";
import { faker } from "@faker-js/faker";
import { Queue, Worker } from "bullmq";

import {
  type ReportError,
  failStartup,
  watchProcessErrors,
} from "./background-errors";
import bullmqRedisConnection from "./bullmq-redis";
import { type QueueWorkerEntry, startQueueWorkers } from "./shared.plugin";

const cleanups: (() => Promise<unknown> | unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function recorder() {
  const reports: { error: unknown; context: Record<string, unknown> }[] = [];
  const report: ReportError = (error, context) => {
    reports.push({ error, context });
  };
  return { reports, report };
}

async function until(condition: () => boolean, timeoutMs = 10_000) {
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
  it("report a job that throws, with its queue, job and attempts", async () => {
    const thrown = new Error("the lesson video is gone");
    const { name, queue, worker } = failingQueue(thrown);
    const { reports, report } = recorder();

    await startQueueWorkers([{ name: "Test", worker }], report);
    await queue.add("transcode", {}, { attempts: 1 });
    await until(() => reports.length > 0);

    expect(reports[0].error).toBe(thrown);
    expect(reports[0].context).toMatchObject({
      source: "queue",
      queue: name,
      job_name: "transcode",
      attempts_made: 1,
      attempts: 1,
    });
  });

  it("report a cron that cannot be registered", async () => {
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
    const steps: string[] = [];
    const failure = new Error("migrations never finished");

    await failStartup(failure, {
      report: (error, context) => {
        expect(error).toBe(failure);
        steps.push(`report ${context.source}`);
      },
      flush: async () => {
        steps.push("flush");
      },
      exit: (code) => {
        steps.push(`exit ${code}`);
      },
    });

    expect(steps).toEqual(["report startup", "flush", "exit 1"]);
  });
});

describe("the process", () => {
  it("reports an uncaught exception and an unhandled rejection", () => {
    const { reports, report } = recorder();
    const stop = watchProcessErrors(report);
    cleanups.push(stop);
    const silence = mock(() => {});
    const original = console.error;
    console.error = silence;
    cleanups.push(() => {
      console.error = original;
    });

    const uncaught = new Error("uncaught");
    const rejected = new Error("rejected");
    process.emit("uncaughtException", uncaught);
    process.emit("unhandledRejection", rejected, Promise.resolve());

    expect(reports).toEqual([
      { error: uncaught, context: { source: "uncaughtException" } },
      { error: rejected, context: { source: "unhandledRejection" } },
    ]);
  });
});
