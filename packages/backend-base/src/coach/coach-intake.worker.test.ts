import { afterAll, describe, expect, it } from "bun:test";
import { db as Database } from "database";

import {
  COACH_INTAKE_DEFAULT_CRON,
  COACH_INTAKE_JOB,
  COACH_INTAKE_QUEUE,
} from "./coach-intake.queue";
import {
  COACH_INTAKE_WORKER_OPTIONS,
  coachIntakeWorker,
  runCoachIntakeTick,
} from "./coach-intake.worker";
import { NOTETAKER_URL } from "./coach-notetaker";
import {
  COACH_NOTETAKER_RETRIEVAL_JOB,
  COACH_NOTETAKER_RETRIEVAL_JOB_OPTIONS,
} from "./coach-notetaker-retrieval.queue";
import {
  COACH_NOTETAKER_RETRIEVAL_WORKER_OPTIONS,
  NOTETAKER_SWEEP_LIMIT,
  coachNotetakerRetrievalWorker,
  runNotetakerRetrieval,
} from "./coach-notetaker-retrieval.worker";
import type { FirefliesDetailClient } from "./fireflies.client";
import {
  COACH_NOTETAKER_SHADOW,
  COACH_NOTETAKER_SINCE,
  NOTETAKER_EXPORT_TOKEN,
} from "./notetaker-exports.client";

const SHADOW_ENV = [
  "FIREFLIES_API_KEY",
  COACH_NOTETAKER_SHADOW,
  NOTETAKER_URL,
  NOTETAKER_EXPORT_TOKEN,
  COACH_NOTETAKER_SINCE,
];

async function withEnv(
  values: Record<string, string>,
  body: () => Promise<void>,
) {
  const saved = Object.fromEntries(SHADOW_ENV.map((n) => [n, process.env[n]]));
  for (const n of SHADOW_ENV) Reflect.deleteProperty(process.env, n);
  Object.assign(process.env, values);
  try {
    await body();
  } finally {
    for (const n of SHADOW_ENV)
      if (saved[n] === undefined) Reflect.deleteProperty(process.env, n);
      else process.env[n] = saved[n];
  }
}

const SHADOW_ON = {
  [COACH_NOTETAKER_SHADOW]: "true",
  [NOTETAKER_URL]: "https://notetaker.example",
  [NOTETAKER_EXPORT_TOKEN]: "export-token",
  [COACH_NOTETAKER_SINCE]: "2026-12-01",
};

const unreachable: FirefliesDetailClient = {
  listTranscripts: async () => {
    throw new Error("the gateway cannot be reached");
  },
  getTranscript: async () => {
    throw new Error("the gateway cannot be reached");
  },
};

/**
 * Task 4.3's scenario is "No operator host is involved". What makes that true
 * is structural rather than behavioural, so this asserts the structure: the
 * pipeline's clock is a BullMQ repeatable job inside VerseMate, and nothing in
 * the coach package reaches a machine outside it or holds a credential that
 * could write to production source control.
 */
describe("the pipeline's clock lives inside VerseMate", () => {
  it("polls on the cadence the host's timer used", () => {
    expect(COACH_INTAKE_DEFAULT_CRON).toBe("*/30 * * * *");
    expect(COACH_INTAKE_QUEUE).toBe("coach-intake");
    expect(COACH_INTAKE_JOB).toBe("coach-intake-run");
  });

  it("no coach module holds a source-control credential or an operator-host address", async () => {
    const dir = new URL(".", import.meta.url).pathname;
    const files = [...new Bun.Glob("*.ts").scanSync(dir)].filter(
      (f) => !f.endsWith(".test.ts"),
    );
    expect(files.length).toBeGreaterThan(5);

    for (const file of files) {
      const source = await Bun.file(`${dir}${file}`).text();
      // Deliberately narrow: a git remote, a push, or an SSH hop.
      expect(source).not.toMatch(/GITHUB_TOKEN|GH_TOKEN|GITEA_TOKEN/);
      expect(source).not.toMatch(/git\s+push|ssh\s+-|scp\s+/);
      expect(source).not.toMatch(/systemctl|crontab/);
    }
  });

  it("the worker does not autorun, the plugin starts it, as every other worker is started", () => {
    // The VALUES, not a regex against this module's text: a source scan passes
    // on a commented-out line and on `concurrency: 10`.
    expect(COACH_INTAKE_WORKER_OPTIONS.autorun).toBe(false);
    // One tick at a time: two would poll the same window and spend provider
    // quota twice for nothing.
    expect(COACH_INTAKE_WORKER_OPTIONS.concurrency).toBe(1);
    expect(COACH_NOTETAKER_RETRIEVAL_WORKER_OPTIONS).toEqual({
      autorun: false,
      concurrency: 1,
    });
  });

  it("a retrieval start while one is waiting or running adds nothing, and a finished one leaves no trace that would swallow the next start", () => {
    expect(COACH_NOTETAKER_RETRIEVAL_JOB_OPTIONS).toEqual({
      jobId: COACH_NOTETAKER_RETRIEVAL_JOB,
      removeOnComplete: true,
      removeOnFail: true,
    });
  });

  it("a missing credential SKIPS loudly rather than reporting an empty poll", async () => {
    // RUN it. The old version asserted that the source text contains
    // `firefliesConfigured()`, which stays true however the call is used.
    // Without the credential every tick would poll nothing and report success,
    // which is indistinguishable from a quiet week.
    const key = process.env.FIREFLIES_API_KEY;
    Reflect.deleteProperty(process.env, "FIREFLIES_API_KEY");
    try {
      const result = await runCoachIntakeTick();
      expect(result.skipped).toBe("no-credential");
      expect(result.observed).toBe(0);
      expect(result.delivered).toBe(0);
    } finally {
      if (key !== undefined) process.env.FIREFLIES_API_KEY = key;
    }
  });

  it("the notetaker shadow runs only when switched on, and is counted apart from the leaders' sessions", async () => {
    const waiting = await Database.getOrCreateConnection()
      .selectFrom("coach_intake_sessions")
      .select("source_session_id")
      .where("source", "=", "notetaker")
      .where("state", "in", ["observed", "held", "retained"])
      .execute();
    expect(waiting).toEqual([]);
    await withEnv({}, async () => {
      const off = await runCoachIntakeTick();
      expect(off.notetaker).toBeUndefined();
    });
    await withEnv(SHADOW_ON, async () => {
      const on = await runCoachIntakeTick({
        notetakerClient: () => unreachable,
        startRetrieval: async () => undefined,
      });
      expect(on.skipped).toBe("no-credential");
      expect(on.notetaker).toMatchObject({ observed: 0, scored: 0 });
      expect(on.delivered).toBe(0);
    });
  });

  it("the shadow runs after the leaders' pipeline, leaves its downloads to the retrieval job, and scores with no mailer; the job fetches only notetaker sessions, a few per run", async () => {
    const conn = Database.getOrCreateConnection();
    const ids = [
      "ff-wkshadow-bot",
      ...[1, 2, 3, 4].map((n) => `notetaker:bot_wkshadow${n}`),
    ];
    const clear = () =>
      conn
        .deleteFrom("coach_intake_sessions")
        .where("source_session_id", "in", ids)
        .execute();
    await clear();
    for (const [i, id] of ids.entries())
      await conn
        .insertInto("coach_intake_sessions")
        .values({
          source_session_id: id,
          source: id.startsWith("notetaker:") ? "notetaker" : "bot",
          shadow: id.startsWith("notetaker:"),
          coach_id: "wkshadow-leader",
          matched_by: "title_match",
          title: "t",
          session_date: "2026-12-10",
          state: "observed",
          parallel_run: true,
          observed_at: new Date(Date.UTC(2000, 0, 1, 0, i)),
        })
        .execute();

    const log: string[] = [];
    const mailers: Array<{ run: string; mailer: unknown }> = [];
    const gateway: FirefliesDetailClient = {
      listTranscripts: async () => {
        log.push("notetaker:list");
        return [];
      },
      getTranscript: async (id) => {
        log.push(`notetaker:get:${id}`);
        return null;
      },
    };
    try {
      await withEnv(SHADOW_ON, async () => {
        await runCoachIntakeTick({
          notetakerClient: () => gateway,
          startRetrieval: async () => {
            log.push("retrieval:start");
          },
          pipeline: (_client, mailer) => ({
            run: async (opts = {}) => {
              const run = opts.shadow === "only" ? "only" : "leaders";
              log.push(`pipeline:${run}`);
              mailers.push({ run, mailer });
              return [];
            },
          }),
        });
        expect(log).toEqual([
          "pipeline:leaders",
          "notetaker:list",
          "pipeline:only",
          "retrieval:start",
        ]);
        log.length = 0;
        const retrieval = await runNotetakerRetrieval(() => gateway);
        expect(retrieval.shadow?.attempted).toBe(NOTETAKER_SWEEP_LIMIT);
        expect(retrieval.live).toBeUndefined();
      });
      expect(NOTETAKER_SWEEP_LIMIT).toBe(3);
      expect(log).toEqual([
        "notetaker:get:notetaker:bot_wkshadow1",
        "notetaker:get:notetaker:bot_wkshadow2",
        "notetaker:get:notetaker:bot_wkshadow3",
      ]);
      expect(mailers[0].mailer).not.toBeNull();
      expect(mailers[1]).toEqual({ run: "only", mailer: null });
    } finally {
      await clear();
    }
  });
});

afterAll(async () => {
  await coachIntakeWorker.waitUntilReady();
  await coachIntakeWorker.close();
  await coachNotetakerRetrievalWorker.waitUntilReady();
  await coachNotetakerRetrievalWorker.close();
});
