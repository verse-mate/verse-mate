const DAY = 24 * 60 * 60_000;
const DAYS_WITHOUT_A_YEAR = 120;

const needsNoYear = (date: Date) =>
  date.getFullYear() === new Date().getFullYear() ||
  Math.abs(Date.now() - date.getTime()) < DAYS_WITHOUT_A_YEAR * DAY;

export const dayOf = (at: string) => {
  const date = new Date(at);
  return date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    ...(needsNoYear(date) ? {} : { year: "numeric" }),
  });
};

export const isToday = (at: string) =>
  new Date(at).toDateString() === new Date().toDateString();

export const timeOf = (at: string) =>
  new Date(at).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });

export const when = (at: string) =>
  `${isToday(at) ? "today" : dayOf(at)} at ${timeOf(at)}`;

export const calendarDay = (date: string) =>
  new Date(date).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
