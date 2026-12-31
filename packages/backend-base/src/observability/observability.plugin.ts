import { type DatabaseUse, databaseUse, poolState } from "database";
import { Elysia } from "elysia";
import { jobLimit, serverRecord } from "../shared/shared.plugin";
import { workerRole } from "../shared/worker-role";
import { hourlyLimit } from "./hourly-limit";
import { watchRuntime } from "./runtime";

const REQUESTS_PER_HOUR = 600;
const RESERVED_REQUESTS = { failed: 100, slow: 100 };
const SLOW_MS = 1_000;

interface Timing extends DatabaseUse {
  route?: string;
  method: string;
  status: number;
  durationMs: number;
}

const timings = new WeakMap<Request, Timing>();
const requestLimit = hourlyLimit(REQUESTS_PER_HOUR, RESERVED_REQUESTS);
let inFlight = 0;

const kindOf = ({ status, durationMs }: Timing) => {
  if (status >= 500) return "failed";
  return durationMs >= SLOW_MS ? "slow" : undefined;
};

function recordRequest(timing: Timing) {
  if (!serverRecord.enabled()) return;
  if (timing.method === "OPTIONS" || timing.route?.startsWith("/health"))
    return;
  const place = requestLimit.admit(kindOf(timing));
  if (!place) return;
  serverRecord.record("api_request", {
    route: timing.route || "unmatched",
    method: timing.method,
    status: timing.status,
    duration_ms: Math.round(timing.durationMs),
    db_queries: timing.queries,
    db_ms: Math.round(timing.queryMs),
    db_wait_ms: Math.round(timing.waitMs),
    reserved: place === "reserved",
  });
}

const timed: Parameters<Elysia["wrap"]>[0] =
  (handle, request) =>
  async (...args: unknown[]) => {
    const timing: Timing = {
      method: request.method,
      status: 500,
      durationMs: 0,
      queries: 0,
      queryMs: 0,
      waitMs: 0,
    };
    timings.set(request, timing);
    const startedAt = performance.now();
    inFlight += 1;
    try {
      const answer: unknown = await databaseUse.run(timing, () =>
        handle(...args),
      );
      if (answer instanceof Response) timing.status = answer.status;
      return answer;
    } finally {
      inFlight -= 1;
      timing.durationMs = performance.now() - startedAt;
      setImmediate(recordRequest, timing);
    }
  };

const runtimeState = () => {
  const { open, idle, waiting } = poolState();
  return {
    in_flight: inFlight,
    db_open: open,
    db_in_use: open - idle,
    db_waiting: waiting,
  };
};

let runtime: ReturnType<typeof watchRuntime> | undefined;

export default new Elysia({ name: "observability" })
  .wrap(timed)
  .onAfterResponse({ as: "global" }, ({ request, route }) => {
    const timing = timings.get(request);
    if (timing) timing.route = route;
  })
  .onStart(() => {
    const component = workerRole();
    runtime = watchRuntime(runtimeState, (minute) =>
      serverRecord.record("server_runtime", {
        component,
        ...minute,
        requests_not_recorded: requestLimit.takeLeftOut(),
        jobs_not_recorded: jobLimit.takeLeftOut(),
      }),
    );
  })
  .onStop(() => runtime?.stop());
