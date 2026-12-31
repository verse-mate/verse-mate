export interface TimedJob {
  id?: string;
  timestamp: number;
  processedOn?: number;
  finishedOn?: number;
  delay: number;
  attemptsMade: number;
  attemptsStarted: number;
  opts: { delay?: number };
}

export interface TimedWorker {
  name: string;
  on(event: "completed", listener: (job: TimedJob) => void): unknown;
  on(event: "failed", listener: (job: TimedJob | undefined) => void): unknown;
}

export interface JobRecord {
  queue: string;
  ok: boolean;
  wait_ms?: number;
  duration_ms?: number;
}

export function watchJobs(
  worker: TimedWorker,
  record: (attempt: JobRecord) => void,
) {
  const retriesDue = new Map<string | undefined, number>();

  const finished = (job: TimedJob | undefined, ok: boolean) => {
    if (!job?.processedOn) return record({ queue: worker.name, ok });
    const now = Date.now();
    const postponedItself = job.attemptsStarted > job.attemptsMade;
    const due = postponedItself
      ? undefined
      : job.attemptsMade > 1
        ? retriesDue.get(job.id)
        : job.timestamp + (job.opts.delay ?? 0);
    record({
      queue: worker.name,
      ok,
      wait_ms:
        due === undefined ? undefined : Math.max(job.processedOn - due, 0),
      duration_ms: now - job.processedOn,
    });
    if (ok || job.finishedOn) retriesDue.delete(job.id);
    else retriesDue.set(job.id, now + job.delay);
  };

  worker.on("completed", (job) => finished(job, true));
  worker.on("failed", (job) => finished(job, false));
}
