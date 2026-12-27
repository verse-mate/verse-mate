import { afterEach, expect, it, setSystemTime } from "bun:test";
import { when } from "./dates";

afterEach(() => {
  setSystemTime();
});

it("says today, the day, and the year once it can be mistaken", () => {
  setSystemTime(new Date("2027-01-10T18:00:00Z"));

  expect(when("2027-01-10T09:05:00Z")).toBe("today at 9:05 AM");
  expect(when("2026-12-25T09:05:00Z")).toBe("December 25 at 9:05 AM");
  expect(when("2026-03-04T09:05:00Z")).toBe("March 4, 2026 at 9:05 AM");
});
