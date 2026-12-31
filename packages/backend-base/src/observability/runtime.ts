import { monitorEventLoopDelay } from "node:perf_hooks";

const SAMPLE_MS = 1_000;
const REPORT_MS = 60_000;
const LOOP_RESOLUTION_MS = 20;
const NANOSECONDS_PER_MS = 1e6;
const BYTES_PER_MB = 1_048_576;

export interface RuntimeState {
  in_flight: number;
  db_open: number;
  db_in_use: number;
  db_waiting: number;
}

export interface RuntimeRecord extends RuntimeState {
  loop_block_ms: number;
  rss_mb: number;
}

const highest = (a: RuntimeState, b: RuntimeState): RuntimeState => ({
  in_flight: Math.max(a.in_flight, b.in_flight),
  db_open: Math.max(a.db_open, b.db_open),
  db_in_use: Math.max(a.db_in_use, b.db_in_use),
  db_waiting: Math.max(a.db_waiting, b.db_waiting),
});

export function watchRuntime(
  state: () => RuntimeState,
  record: (minute: RuntimeRecord) => void,
) {
  const loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
  loop.enable();
  let peak = state();

  const sample = () => {
    peak = highest(peak, state());
  };
  const report = () => {
    sample();
    record({
      ...peak,
      loop_block_ms: Math.round(loop.max / NANOSECONDS_PER_MS),
      rss_mb: Math.round(process.memoryUsage.rss() / BYTES_PER_MB),
    });
    loop.reset();
    peak = state();
  };

  const timers = [
    setInterval(sample, SAMPLE_MS),
    setInterval(report, REPORT_MS),
  ];
  for (const timer of timers) timer.unref();

  return {
    report,
    stop: () => {
      for (const timer of timers) clearInterval(timer);
      loop.disable();
    },
  };
}
