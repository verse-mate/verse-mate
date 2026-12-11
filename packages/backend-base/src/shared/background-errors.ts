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

export function watchWorkerErrors(worker: WatchedWorker, report: ReportError) {
  worker.on("failed", (job, error) =>
    report(error, {
      source: "queue",
      queue: worker.name,
      job_name: job?.name,
      job_id: job?.id,
      attempts_made: job?.attemptsMade,
      attempts: job?.opts.attempts ?? 1,
    }),
  );
  worker.on("error", (error) =>
    report(error, { source: "queue", queue: worker.name }),
  );
}

export async function failStartup(
  error: unknown,
  {
    report,
    flush,
    exit,
  }: {
    report: ReportError;
    flush: () => Promise<unknown>;
    exit: (code: number) => void;
  },
) {
  console.error(error);
  report(error, { source: "startup" });
  await flush();
  exit(1);
}

export function watchProcessErrors(report: ReportError) {
  const uncaught = (error: Error) => {
    console.error(error);
    report(error, { source: "uncaughtException" });
  };
  const rejected = (reason: unknown) => {
    console.error(reason);
    report(reason, { source: "unhandledRejection" });
  };
  process.on("uncaughtException", uncaught);
  process.on("unhandledRejection", rejected);
  return () => {
    process.off("uncaughtException", uncaught);
    process.off("unhandledRejection", rejected);
  };
}
