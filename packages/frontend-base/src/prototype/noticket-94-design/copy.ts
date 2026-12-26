import { type Item, type Kind, NOW } from "./api";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const first = (name: string) => name.split(" ")[0];

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

export function since(at: string) {
  const gone = NOW.getTime() - new Date(at).getTime();
  if (gone < HOUR)
    return count(Math.max(1, Math.floor(gone / MINUTE)), "minute");
  if (gone < 2 * DAY) return count(Math.floor(gone / HOUR), "hour");
  return count(Math.floor(gone / DAY), "day");
}

export function when(at: string) {
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
  const same =
    date.toISOString().slice(0, 10) === NOW.toISOString().slice(0, 10);
  if (same) return `today at ${time}`;
  const day = date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
    ...(date.getUTCFullYear() === NOW.getUTCFullYear()
      ? {}
      : { year: "numeric" }),
  });
  return `${day} at ${time}`;
}

export const dayOf = (at: string) =>
  new Date(at).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

export const KIND: Record<Kind, string> = {
  help: "Help was offered",
  refused: "Refused comment",
  reported_comment: "Reported comment",
  reported_person: "Reported person",
};

export function title({ kind, person, about }: Item) {
  const name = first(person.name);
  if (kind === "help") return `${name} was offered help`;
  if (kind === "refused") return `Refused comment by ${name}`;
  if (kind === "reported_comment") return `Reported comment by ${name}`;
  return about === "picture"
    ? `${name}’s picture was reported`
    : `${name} was reported`;
}

export const sentence = (text: string) => text[0].toUpperCase() + text.slice(1);

export function because(item: Item) {
  if (item.kind === "help") return "May be in danger";
  if (item.kind === "refused") return sentence(item.rule ?? "");
  const all = [...new Set((item.reports ?? []).map(({ reason }) => reason))];
  return all
    .map((reason, i) =>
      i && !reason.startsWith("I’m") ? reason.toLowerCase() : reason,
    )
    .join(", ");
}

const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);

export const worried = (item: Item) =>
  item.kind === "reported_comment" && item.urgent;

export function why(item: Item) {
  const name = first(item.person.name);
  switch (item.kind) {
    case "help":
      return `The check found that ${name} may be in danger. Nobody else saw the comment, and it can’t be published.`;
    case "refused":
      return `Refused by the check: ${item.rule}. Nobody else saw it.`;
    case "reported_comment":
      return item.hidden_by_check
        ? "The second check hid it from everyone else."
        : "The others still see it.";
    default:
      return `Nothing has changed for anyone. ${name} was not told.`;
  }
}

export function reasons(item: Item) {
  const all = item.reports ?? [];
  return [...new Set(all.map(({ reason }) => reason))].map((reason) => {
    const reports = all.filter((report) => report.reason === reason);
    return { reason, reports, by: people(reports.length) };
  });
}

export type Choice = {
  id: string;
  label: string;
  confirm: string;
  effect: (item: Item) => string;
  danger?: boolean;
};

const CHOICES: Record<Kind, [Choice, Choice]> = {
  refused: [
    {
      id: "keep-refused",
      label: "Keep Refused",
      confirm: "Keep Refused",
      effect: ({ person }) =>
        `Nobody else sees ${first(person.name)}’s comment. ${first(person.name)} already knows it was not published.`,
    },
    {
      id: "publish",
      label: "Publish",
      confirm: "Publish",
      effect: ({ person }) =>
        `${first(person.name)}’s comment appears in the conversation, dated now. The people it was for can see it.`,
    },
  ],
  help: [
    {
      id: "wrote",
      label: "I Wrote to Them",
      confirm: "Mark as Answered",
      effect: ({ person }) =>
        `The item closes and says that you wrote to ${first(person.name)}.`,
    },
    {
      id: "no-need",
      label: "Nobody Wrote",
      confirm: "Mark as Answered",
      effect: ({ person }) =>
        `${first(person.name)} was due an email today. The item closes and says that nobody wrote.`,
    },
  ],
  reported_comment: [
    {
      id: "remove",
      label: "Remove",
      confirm: "Remove",
      danger: true,
      effect: ({ person }) =>
        `The comment disappears for everyone but ${first(person.name)}, who sees it marked as removed, with the rules and our address.`,
    },
    {
      id: "keep",
      label: "Keep",
      confirm: "Keep",
      effect: ({ hidden_by_check, reports = [] }) =>
        hidden_by_check
          ? `The comment comes back for everyone except the ${reports.length === 1 ? "person" : `${reports.length} people`} who reported it.`
          : `The others go on seeing the comment. The ${reports.length === 1 ? "person who reported it doesn’t" : `${reports.length} people who reported it don’t`}.`,
    },
  ],
  reported_person: [
    {
      id: "hide",
      label: "Hide Name and Picture",
      confirm: "Hide",
      danger: true,
      effect: ({ person }) =>
        `Other readers see “VerseMate reader” and no picture, also after ${first(person.name)} signs in again. ${first(person.name)} sees that it was hidden, with our address.`,
    },
    {
      id: "no-action",
      label: "No Action",
      confirm: "Close",
      effect: ({ person }) =>
        `The item closes and nothing changes for anyone. ${first(person.name)} is not told.`,
    },
  ],
};

export const choices = (item: Item): Choice[] => {
  const pair = CHOICES[item.kind];
  return item.deleted_at && item.kind === "refused" ? [pair[0]] : pair;
};
