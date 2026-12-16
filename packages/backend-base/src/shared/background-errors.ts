export type ReportError = (
  error: unknown,
  context: Record<string, unknown>,
) => void;

export interface FailedJob {
  id?: string;
  name: string;
  attemptsMade: number;
  opts: { attempts?: number };
}

export interface WatchedWorker {
  name: string;
  on(
    event: "failed",
    listener: (job: FailedJob | undefined, error: Error) => void,
  ): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export interface ExitAfterReport {
  report: ReportError;
  flush: () => Promise<unknown>;
  exit: (code: number) => void;
}

export const WORKER_ERROR_INTERVAL_MS = 60_000;

export function watchWorkerErrors(
  worker: WatchedWorker,
  report: ReportError,
  now: () => number = Date.now,
) {
  worker.on("failed", (job, error) => {
    const attempts = job?.opts.attempts ?? 1;
    report(error, {
      source: "queue",
      queue: worker.name,
      job_name: job?.name,
      job_id: job?.id,
      attempts_made: job?.attemptsMade,
      attempts,
      final: job === undefined || job.attemptsMade >= attempts,
    });
  });
  const lastReported = new Map<string, number>();
  worker.on("error", (error) => {
    const last = lastReported.get(error.message);
    if (last !== undefined && now() - last < WORKER_ERROR_INTERVAL_MS) return;
    lastReported.set(error.message, now());
    report(error, { source: "queue", queue: worker.name });
  });
}

export async function exitAfterReport(
  error: unknown,
  source: string,
  { report, flush, exit }: ExitAfterReport,
) {
  console.error(error);
  report(error, { source });
  await flush();
  exit(1);
}

export function failStartup(error: unknown, deps: ExitAfterReport) {
  return exitAfterReport(error, "startup", deps);
}

export function watchProcessErrors(deps: ExitAfterReport) {
  let exiting = false;
  const fail = (source: string) => (error: unknown) => {
    if (exiting) {
      console.error(error);
      return;
    }
    exiting = true;
    void exitAfterReport(error, source, deps);
  };
  const uncaught = fail("uncaughtException");
  const rejected = fail("unhandledRejection");
  process.on("uncaughtException", uncaught);
  process.on("unhandledRejection", rejected);
  return () => {
    process.off("uncaughtException", uncaught);
    process.off("unhandledRejection", rejected);
  };
}
