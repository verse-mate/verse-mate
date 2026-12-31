import { describe, expect, it } from "bun:test";
import { hourlyLimit } from "./hourly-limit";

const HOUR_MS = 3_600_000;

const limitAt = (total: number, reserved: number) => {
  const clock = { now: 10 * HOUR_MS };
  return { clock, limit: hourlyLimit(total, reserved, () => clock.now) };
};

const admitted = (
  limit: ReturnType<typeof hourlyLimit>,
  times: number,
  matters: boolean,
) => {
  const places = Array.from({ length: times }, () => limit.admit(matters));
  return {
    ordinary: places.filter((place) => place === "ordinary").length,
    reserved: places.filter((place) => place === "reserved").length,
  };
};

describe("how many records an hour may hold", () => {
  it("keeps a part for the requests that matter once the rest is used", () => {
    const { limit } = limitAt(800, 200);
    expect(admitted(limit, 601, false)).toEqual({ ordinary: 600, reserved: 0 });
    expect(admitted(limit, 201, true)).toEqual({ ordinary: 0, reserved: 200 });
  });

  it("does not mark a slow request recorded before the limit", () => {
    const { limit } = limitAt(800, 200);
    expect(admitted(limit, 600, true)).toEqual({ ordinary: 600, reserved: 0 });
  });

  it("reports what was left out once", () => {
    const { limit } = limitAt(100, 25);
    admitted(limit, 80, false);
    expect(limit.takeLeftOut()).toBe(5);
    expect(limit.takeLeftOut()).toBe(0);
  });

  it("starts again with the next hour and still reports the last one's loss", () => {
    const { clock, limit } = limitAt(100, 25);
    admitted(limit, 76, false);
    clock.now += HOUR_MS;
    expect(limit.admit(false)).toBe("ordinary");
    expect(limit.takeLeftOut()).toBe(1);
  });
});
