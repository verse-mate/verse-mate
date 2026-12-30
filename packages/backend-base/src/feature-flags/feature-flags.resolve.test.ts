import { describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import { bucketOf, resolveFlag } from "./feature-flags.resolve";

const flag = (enabled: boolean, rollout: number, key = "a") => ({
  key,
  enabled,
  rollout,
});

describe("resolveFlag", () => {
  const user = randomUUID();

  it("a pin on wins over a switch that is off", () => {
    expect(resolveFlag(flag(false, 0), true, user)).toBe(true);
  });

  it("a pin off wins over a switch that is on", () => {
    expect(resolveFlag(flag(true, 100), false, user)).toBe(false);
  });

  it("the switch beats the rollout", () => {
    expect(resolveFlag(flag(true, 0), undefined, user)).toBe(true);
  });

  it("a missing flag is off", () => {
    expect(resolveFlag(undefined, undefined, user)).toBe(false);
  });

  it("an account keeps the same bucket every time", () => {
    expect(bucketOf("a", user)).toBe(bucketOf("a", user));
  });

  it("raising 10% to 20% keeps every account that had it", () => {
    for (let i = 0; i < 2000; i++) {
      const id = randomUUID();
      if (resolveFlag(flag(false, 10), undefined, id))
        expect(resolveFlag(flag(false, 20), undefined, id)).toBe(true);
    }
  });

  it("two flags at 10% choose different accounts", () => {
    const total = 10000;
    let a = 0;
    let b = 0;
    let both = 0;
    for (let i = 0; i < total; i++) {
      const id = randomUUID();
      const inA = resolveFlag(flag(false, 10, "a"), undefined, id);
      const inB = resolveFlag(flag(false, 10, "b"), undefined, id);
      if (inA) a++;
      if (inB) b++;
      if (inA && inB) both++;
    }
    expect(a / total).toBeGreaterThan(0.08);
    expect(a / total).toBeLessThan(0.12);
    expect(b / total).toBeGreaterThan(0.08);
    expect(b / total).toBeLessThan(0.12);
    expect(both / total).toBeGreaterThan(0.005);
    expect(both / total).toBeLessThan(0.015);
  });
});
