export type ScheduleStatus =
  | { kind: "on_track" }
  | { kind: "behind"; count: number }
  | { kind: "ahead"; count: number };

const DAY_MS = 86_400_000;

const toTime = (date: string) => Date.parse(`${date}T00:00:00Z`);

export function addDays(date: string, days: number): string {
  return new Date(toTime(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toTime(to) - toTime(from)) / DAY_MS);
}

export function dayDate(startDate: string, dayNumber: number): string {
  return addDays(startDate, dayNumber - 1);
}

export function dayDue(
  startDate: string,
  today: string,
  duration: number,
): number {
  return Math.min(Math.max(daysBetween(startDate, today) + 1, 1), duration);
}

export function missedDays(
  startDate: string,
  today: string,
  duration: number,
  completed: ReadonlySet<number>,
): number[] {
  const missed: number[] = [];
  for (let day = 1; day <= duration; day++) {
    if (dayDate(startDate, day) >= today) break;
    if (!completed.has(day)) missed.push(day);
  }
  return missed;
}

export function scheduleStatus(
  startDate: string,
  today: string,
  duration: number,
  completed: ReadonlySet<number>,
): ScheduleStatus {
  const missed = missedDays(startDate, today, duration, completed).length;
  if (missed > 0) return { kind: "behind", count: missed };
  const ahead = [...completed].filter(
    (day) => day <= duration && dayDate(startDate, day) > today,
  ).length;
  if (ahead > 0) return { kind: "ahead", count: ahead };
  return { kind: "on_track" };
}

export function catchUpStartDate(
  today: string,
  completed: ReadonlySet<number>,
): string {
  let unbroken = 0;
  while (completed.has(unbroken + 1)) unbroken++;
  return addDays(today, -unbroken);
}

export function streaks(
  readingDates: readonly string[],
  today: string,
): { current: number; best: number } {
  const dates = [...new Set(readingDates)].sort();
  let best = 0;
  let run = 0;
  let previous: string | undefined;
  for (const date of dates) {
    run =
      previous !== undefined && daysBetween(previous, date) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    previous = date;
  }
  const read = new Set(dates);
  let cursor = read.has(today) ? today : addDays(today, -1);
  let current = 0;
  while (read.has(cursor)) {
    current++;
    cursor = addDays(cursor, -1);
  }
  return { current, best };
}

export function lastSevenDays(
  readingDates: readonly string[],
  today: string,
): { date: string; read: boolean }[] {
  const read = new Set(readingDates);
  return Array.from({ length: 7 }, (_, index) => {
    const date = addDays(today, index - 6);
    return { date, read: read.has(date) };
  });
}
