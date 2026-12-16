import { describe, expect, it } from "bun:test";
import { narrowsRollout, parseRollout } from "./rollout";

describe("rollout", () => {
  it("asks for confirmation only when narrowing", () => {
    expect(narrowsRollout(50, 10)).toBe(true);
    expect(narrowsRollout(10, 50)).toBe(false);
    expect(narrowsRollout(10, 10)).toBe(false);
  });

  it("accepts whole numbers from 0 to 100 only", () => {
    expect(parseRollout("0")).toBe(0);
    expect(parseRollout(" 100 ")).toBe(100);
    expect(parseRollout("101")).toBeNull();
    expect(parseRollout("12.5")).toBeNull();
    expect(parseRollout("")).toBeNull();
  });
});
