import { describe, expect, it } from "bun:test";
import { parseRollout, rolloutAction } from "./rollout";

describe("rollout", () => {
  it("asks for confirmation only when narrowing", () => {
    expect(rolloutAction(50, "10")).toEqual({ type: "confirm", rollout: 10 });
    expect(rolloutAction(10, "50")).toEqual({ type: "save", rollout: 50 });
    expect(rolloutAction(10, "10")).toEqual({ type: "save", rollout: 10 });
  });

  it("refuses input that is not a whole number from 0 to 100", () => {
    expect(rolloutAction(10, "abc")).toEqual({ type: "refuse" });
    expect(parseRollout("0")).toBe(0);
    expect(parseRollout(" 100 ")).toBe(100);
    expect(parseRollout("101")).toBeNull();
    expect(parseRollout("12.5")).toBeNull();
    expect(parseRollout("")).toBeNull();
  });
});
