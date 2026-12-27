import { describe, expect, it } from "bun:test";
import {
  catchUpStartDate,
  dayDate,
  dayDue,
  lastSevenDays,
  missedDays,
  scheduleStatus,
  startsOn,
  streaks,
} from "./plan-schedule";

const done = (...days: number[]) => new Set(days);

describe("a plan's days follow its start date", () => {
  it("dates day 1 on the start date and day 30 twenty-nine days later", () => {
    expect(dayDate("2026-12-01", 1)).toBe("2026-12-01");
    expect(dayDate("2026-12-01", 30)).toBe("2026-12-30");
    expect(dayDate("2026-12-20", 15)).toBe("2027-01-03");
  });

  it("makes the day due today's day, or the last day once its dates have passed", () => {
    expect(dayDue("2026-12-01", "2026-12-03", 30)).toBe(3);
    expect(dayDue("2026-12-01", "2027-02-01", 30)).toBe(30);
    expect(dayDue("2026-12-02", "2026-12-01", 30)).toBe(1);
  });
});

describe("the status of a plan", () => {
  it("is on track when days 1 and 2 are done and today is day 3", () => {
    expect(scheduleStatus("2026-12-01", "2026-12-03", 30, done(1, 2))).toEqual({
      kind: "on_track",
    });
  });

  it("counts days 3 and 4 as missed when today is day 5", () => {
    expect(scheduleStatus("2026-12-01", "2026-12-05", 30, done(1, 2))).toEqual({
      kind: "behind",
      count: 2,
    });
    expect(missedDays("2026-12-01", "2026-12-05", 30, done(1, 2))).toEqual([
      3, 4,
    ]);
  });

  it("is 2 days ahead when today is day 2 and days 1 to 4 are done", () => {
    expect(
      scheduleStatus("2026-12-01", "2026-12-02", 30, done(1, 2, 3, 4)),
    ).toEqual({ kind: "ahead", count: 2 });
  });

  it("is 2 days ahead when today's day is unread but days 3 and 4 are done", () => {
    expect(
      scheduleStatus("2026-12-01", "2026-12-02", 30, done(1, 3, 4)),
    ).toEqual({ kind: "ahead", count: 2 });
  });

  it("reports missed days before days ahead", () => {
    expect(scheduleStatus("2026-12-01", "2026-12-03", 30, done(2, 5))).toEqual({
      kind: "behind",
      count: 1,
    });
  });
});

describe("Catch Me Up", () => {
  it("dates the last unbroken completed day on yesterday", () => {
    const start = catchUpStartDate("2026-12-06", done(1, 2));
    expect(start).toBe("2026-12-04");
    expect(dayDate(start, 2)).toBe("2026-12-05");
    expect(dayDue(start, "2026-12-06", 30)).toBe(3);
    expect(scheduleStatus(start, "2026-12-06", 30, done(1, 2))).toEqual({
      kind: "on_track",
    });
  });

  it("keeps a day completed after a gap and reports it as a day ahead", () => {
    const start = catchUpStartDate("2026-12-07", done(1, 2, 5));
    expect(dayDate(start, 2)).toBe("2026-12-06");
    expect(dayDue(start, "2026-12-07", 30)).toBe(3);
    expect(scheduleStatus(start, "2026-12-07", 30, done(1, 2, 5))).toEqual({
      kind: "ahead",
      count: 1,
    });
  });

  it("dates day 1 on today when day 1 is not complete", () => {
    expect(catchUpStartDate("2026-12-07", done(2, 3))).toBe("2026-12-07");
  });
});

describe("a plan joined on its day 4", () => {
  const START = "2027-01-05";
  const status = (today: string, ...days: number[]) =>
    scheduleStatus(START, today, 7, done(...days), 4);

  it("misses only days from there on", () => {
    expect(status("2027-01-08")).toEqual({ kind: "on_track" });
    expect(status("2027-01-10", 4)).toEqual({ kind: "behind", count: 1 });
    expect(missedDays(START, "2027-01-10", 7, done(4), 4)).toEqual([5]);
  });

  it("catches up from the first day that counts", () => {
    const today = "2027-01-12";
    const start = catchUpStartDate(today, done(4, 5, 6), 4);
    expect(dayDate(start, 6)).toBe("2027-01-11");
    expect(dayDue(start, today, 7)).toBe(7);
    expect(scheduleStatus(start, today, 7, done(4, 5, 6), 4)).toEqual({
      kind: "on_track",
    });
    expect(dayDate(catchUpStartDate(today, done(1, 5), 4), 4)).toBe(today);
  });
});

describe("a plan that has not started", () => {
  it("says its first day until that day comes where the reader is", () => {
    expect(startsOn("2027-01-05", "2027-01-03")).toBe("2027-01-05");
    expect(startsOn("2027-01-05", "2027-01-05")).toBeNull();
    expect(scheduleStatus("2027-01-05", "2027-01-03", 7, done())).toEqual({
      kind: "on_track",
    });
  });
});

describe("the reading streak", () => {
  it("is 3 on 3 December after plan days on 1, 2 and 3 December", () => {
    expect(
      streaks(["2026-12-01", "2026-12-02", "2026-12-03"], "2026-12-03"),
    ).toEqual({ current: 3, best: 3 });
  });

  it("is still 2 on 3 December before reading that day", () => {
    expect(streaks(["2026-12-01", "2026-12-02"], "2026-12-03")).toEqual({
      current: 2,
      best: 2,
    });
  });

  it("restarts at 1 after a day without reading and keeps the best", () => {
    const fiveEndingDecember2 = [
      "2026-11-28",
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ];
    expect(
      streaks([...fiveEndingDecember2, "2026-12-04"], "2026-12-04"),
    ).toEqual({ current: 1, best: 5 });
  });

  it("is 0 when the last reading day was before yesterday", () => {
    expect(streaks(["2026-12-01"], "2026-12-03")).toEqual({
      current: 0,
      best: 1,
    });
    expect(streaks([], "2026-12-03")).toEqual({ current: 0, best: 0 });
  });

  it("marks the last seven calendar days that were reading days", () => {
    expect(
      lastSevenDays(["2026-11-30", "2026-12-03", "2026-12-06"], "2026-12-06"),
    ).toEqual([
      { date: "2026-11-30", read: true },
      { date: "2026-12-01", read: false },
      { date: "2026-12-02", read: false },
      { date: "2026-12-03", read: true },
      { date: "2026-12-04", read: false },
      { date: "2026-12-05", read: false },
      { date: "2026-12-06", read: true },
    ]);
  });
});
