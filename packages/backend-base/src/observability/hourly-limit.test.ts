import { describe, expect, it } from "bun:test";
import { hourlyLimit } from "./hourly-limit";

const HOUR_MS = 3_600_000;

const limitAt = (
  ordinary: number,
  reserved: { failed: number; slow: number },
) => {
  const clock = { now: 10 * HOUR_MS };
  return { clock, limit: hourlyLimit(ordinary, reserved, () => clock.now) };
};

const REQUESTS = { failed: 100, slow: 100 };
const JOBS = { failed: 25, slow: 0 };

const admitted = (
  limit: ReturnType<typeof limitAt>["limit"],
  times: number,
  kind?: "failed" | "slow",
) => {
  const places = Array.from({ length: times }, () => limit.admit(kind));
  return {
    ordinary: places.filter((place) => place === "ordinary").length,
    reserved: places.filter((place) => place === "reserved").length,
  };
};

describe("how many records an hour may hold", () => {
  it("keeps a part for the failed ones that slow ones cannot use up", () => {
    const { limit } = limitAt(600, REQUESTS);
    expect(admitted(limit, 601)).toEqual({ ordinary: 600, reserved: 0 });
    expect(admitted(limit, 101, "slow")).toEqual({
      ordinary: 0,
      reserved: 100,
    });
    expect(admitted(limit, 101, "failed")).toEqual({
      ordinary: 0,
      reserved: 100,
    });
  });

  it("does not mark a slow request recorded before the limit", () => {
    const { limit } = limitAt(600, REQUESTS);
    expect(admitted(limit, 600, "slow")).toEqual({
      ordinary: 600,
      reserved: 0,
    });
  });

  it("reports what was left out once", () => {
    const { limit } = limitAt(75, JOBS);
    admitted(limit, 80);
    expect(limit.takeLeftOut()).toBe(5);
    expect(limit.takeLeftOut()).toBe(0);
  });

  it("starts again with the next hour and still reports the last one's loss", () => {
    const { clock, limit } = limitAt(75, JOBS);
    admitted(limit, 76);
    clock.now += HOUR_MS;
    expect(limit.admit()).toBe("ordinary");
    expect(limit.takeLeftOut()).toBe(1);
  });
});
