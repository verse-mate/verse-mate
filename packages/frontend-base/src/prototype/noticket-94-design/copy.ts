import { type Decision, type Item, type Kind, NOW, type Verdict } from "./api";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const KEPT_DAYS = 90;

export const first = (name = "") => name.split(" ")[0];

const nameOf = ({ person }: Item) => first(person?.name);

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

export function since(at: string) {
  const gone = NOW.getTime() - new Date(at).getTime();
  if (gone < HOUR)
    return count(Math.max(1, Math.floor(gone / MINUTE)), "minute");
  if (gone < 2 * DAY) return count(Math.floor(gone / HOUR), "hour");
  return count(Math.floor(gone / DAY), "day");
}

const sameYear = (date: Date) =>
  date.getUTCFullYear() === NOW.getUTCFullYear() ||
  NOW.getTime() - date.getTime() < 120 * DAY;

export const dayOf = (at: string) => {
  const date = new Date(at);
  return date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
    ...(sameYear(date) ? {} : { year: "numeric" }),
  });
};

const isToday = (at: string) =>
  at.slice(0, 10) === NOW.toISOString().slice(0, 10);

const timeOf = (at: string) =>
  new Date(at).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });

export const when = (at: string) =>
  `${isToday(at) ? "today" : dayOf(at)} at ${timeOf(at)}`;

export const shortDay = (at: string) => (isToday(at) ? timeOf(at) : dayOf(at));

export const erasedOn = (at: string) =>
  dayOf(new Date(new Date(at).getTime() + KEPT_DAYS * DAY).toISOString());

export const KIND: Record<Kind, string> = {
  help: "Help was offered",
  refused: "Refused comment",
  reported_comment: "Reported comment",
  reported_person: "Reported person",
};

export function title(item: Item) {
  const { kind, person, about } = item;
  const name = nameOf(item);
  if (!person) return KIND[kind];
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
  const name = nameOf(item);
  switch (item.kind) {
    case "help":
      return `The check found that ${name} may be in danger. Nobody else saw the comment, and it can’t be published.`;
    case "refused":
      return item.erased_at
        ? `Refused by the check: ${item.rule}.`
        : `Refused by the check: ${item.rule}. Nobody else saw it.`;
    case "reported_comment":
      if (item.decisions.length) return null;
      return item.hidden_by_check
        ? "The second check hid it from everyone else."
        : "The others still see it.";
    default:
      return item.decisions.length
        ? null
        : `Nothing has changed for anyone. ${name} was not told.`;
  }
}

export function reasons(item: Item) {
  const all = item.reports ?? [];
  return [...new Set(all.map(({ reason }) => reason))].map((reason) => {
    const reports = all.filter((report) => report.reason === reason);
    return { reason, reports, by: people(reports.length) };
  });
}

const DID: Record<Verdict, string> = {
  "keep-refused": "Kept refused",
  publish: "Published",
  wrote: "Answered, someone wrote",
  "nobody-wrote": "Closed, nobody wrote",
  remove: "Removed",
  keep: "Kept",
  hide: "Name and picture hidden",
  "no-action": "No action",
};

export const did = ({ what, stopped }: Decision) =>
  stopped ? `${DID[what]}, and stopped from commenting` : DID[what];

const PAST: Record<Verdict, (name: string) => string> = {
  "keep-refused": () => "kept this comment refused",
  publish: () => "published this comment",
  wrote: (name) => `wrote to ${name}`,
  "nobody-wrote": () => "closed this without writing",
  remove: () => "removed this comment",
  keep: () => "kept this comment",
  hide: (name) => `hid ${name}’s name and picture`,
  "no-action": () => "closed this with no action",
};

export const taken = (item: Item, { by, what, at }: Decision) =>
  `${first(by)} ${PAST[what](nameOf(item))} ${since(at) === "1 minute" ? "a minute" : since(at)} ago.`;

export const lastOne = (item: Item, decision: Decision) => {
  const what =
    decision.what === "keep-refused"
      ? "kept a comment refused"
      : PAST[decision.what](nameOf(item)).replace("this comment", "a comment");
  return `${first(decision.by)} ${what} ${when(decision.at)}.`;
};

export type Choice = {
  id: Verdict;
  label: string;
  ask: (name: string) => string;
  effect: (item: Item) => string;
  after: (item: Item) => string;
  danger?: boolean;
};

const reporters = ({ reports = [] }: Item) => reports.length;
const last = ({ decisions }: Item) => decisions[0]?.what;

const CHOICES: Record<Kind, [Choice, Choice]> = {
  refused: [
    {
      id: "keep-refused",
      label: "Keep Refused",
      ask: (name) => `Keep ${name}’s comment refused?`,
      effect: (item) =>
        last(item) === "publish"
          ? `The comment disappears for everyone but ${nameOf(item)}, who sees it marked as removed, with the rules and our address.`
          : `Nobody else sees ${nameOf(item)}’s comment. ${nameOf(item)} already knows it was not published.`,
      after: () => "Kept refused.",
    },
    {
      id: "publish",
      label: "Publish",
      ask: (name) => `Publish ${name}’s comment?`,
      effect: (item) =>
        `${nameOf(item)}’s comment appears in the conversation, dated now. The people it was for can see it.`,
      after: (item) =>
        `Published. ${nameOf(item)}’s comment is in the conversation.`,
    },
  ],
  help: [
    {
      id: "wrote",
      label: "I Wrote to Them",
      ask: (name) => `Did you write to ${name}?`,
      effect: (item) =>
        `The item closes and says that you wrote to ${nameOf(item)}.`,
      after: (item) => `Closed. It says that you wrote to ${nameOf(item)}.`,
    },
    {
      id: "nobody-wrote",
      label: "Nobody Wrote",
      ask: (name) => `Close without writing to ${name}?`,
      effect: (item) =>
        `${nameOf(item)} was due an email today. The item closes and says that nobody wrote.`,
      after: () => "Closed. It says that nobody wrote.",
    },
  ],
  reported_comment: [
    {
      id: "remove",
      label: "Remove",
      danger: true,
      ask: (name) => `Remove ${name}’s comment?`,
      effect: (item) =>
        item.hidden_by_check
          ? `The comment stays hidden from everyone but ${nameOf(item)}, who sees it marked as removed, with the rules and our address.`
          : `The comment disappears for everyone but ${nameOf(item)}, who sees it marked as removed, with the rules and our address.`,
      after: (item) => `Removed. Only ${nameOf(item)} still sees it.`,
    },
    {
      id: "keep",
      label: "Keep",
      ask: (name) => `Keep ${name}’s comment?`,
      effect: (item) => {
        if (worried(item))
          return "Nothing changes for anyone. The person who is worried goes on seeing the comment too.";
        const n = reporters(item);
        if (item.hidden_by_check || last(item) === "remove")
          return `The comment comes back for everyone except the ${n === 1 ? "person" : `${n} people`} who reported it.`;
        return `The others go on seeing the comment. The ${n === 1 ? "person who reported it doesn’t" : `${n} people who reported it don’t`}.`;
      },
      after: (item) =>
        item.hidden_by_check || last(item) === "remove"
          ? "Kept. The comment is back."
          : "Kept. The others still see it.",
    },
  ],
  reported_person: [
    {
      id: "hide",
      label: "Hide Name and Picture",
      danger: true,
      ask: (name) => `Hide ${name}’s name and picture?`,
      effect: (item) =>
        `Other readers see “VerseMate reader” and no picture, also after ${nameOf(item)} signs in again. ${nameOf(item)} sees that it was hidden, with our address.`,
      after: () => "Hidden. Other readers see “VerseMate reader”.",
    },
    {
      id: "no-action",
      label: "No Action",
      ask: () => "Close with no action?",
      effect: (item) =>
        last(item) === "hide"
          ? `Other readers see ${nameOf(item)}’s name and picture again.`
          : `The item closes and nothing changes for anyone. ${nameOf(item)} is not told.`,
      after: () => "Closed with no action.",
    },
  ],
};

export const choices = (item: Item): Choice[] => {
  const pair = CHOICES[item.kind];
  return item.deleted_at && item.kind === "refused" ? [pair[0]] : pair;
};

export const heldUntilShown = (item: Item): Verdict | null => {
  if (!item.covered) return null;
  if (item.kind === "refused") return "publish";
  return item.kind === "reported_comment" ? "keep" : "no-action";
};
