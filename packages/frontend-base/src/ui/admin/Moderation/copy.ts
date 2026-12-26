import type { Decided, DecisionName, Item, Row } from "./moderationApi";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const KEPT_DAYS = 90;
const DAYS_WITHOUT_A_YEAR = 120;

export type Kind = Row["kind"];
type Rule = NonNullable<Item["rule"]>;

export const first = (name?: string | null) => (name ?? "").split(" ")[0];

const staff = (by: string | null) => by ?? "someone who left the team";

const nameOf = (item: Item) => first(item.person?.name) || "This person";

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

export const sentence = (text: string) => text[0].toUpperCase() + text.slice(1);

export function since(at: string) {
  const gone = Date.now() - Date.parse(at);
  if (gone < HOUR)
    return count(Math.max(1, Math.floor(gone / MINUTE)), "minute");
  if (gone < 2 * DAY) return count(Math.floor(gone / HOUR), "hour");
  return count(Math.floor(gone / DAY), "day");
}

const ago = (at: string) =>
  since(at) === "1 minute" ? "a minute ago" : `${since(at)} ago`;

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

const isToday = (at: string) =>
  new Date(at).toDateString() === new Date().toDateString();

const timeOf = (at: string) =>
  new Date(at).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });

export const when = (at: string) =>
  `${isToday(at) ? "today" : dayOf(at)} at ${timeOf(at)}`;

export const shortDay = (at: string) => (isToday(at) ? timeOf(at) : dayOf(at));

const erasedOn = (at: string) =>
  dayOf(new Date(Date.parse(at) + KEPT_DAYS * DAY).toISOString());

export const KIND: Record<Kind, string> = {
  help: "Help was offered",
  refused: "Refused comment",
  reported_comment: "Reported comment",
  reported_person: "Reported person",
};

const RULE: Record<Rule, string> = {
  insult: "insult or bullying",
  hatred: "hatred",
  sexual: "sexual content",
  minors: "sexual content involving a minor",
  violence: "violence",
  profanity: "profanity",
  spam: "advertising or spam",
  private_details: "private details",
  other: "another community rule",
};

const REASON: Record<string, string> = {
  insult: "Insult or bullying",
  hatred: "Hatred",
  sexual: "Sexual content",
  violence: "Violence",
  spam: "Spam",
  worried: "I’m worried about this person",
  other: "Something else",
  name: "Their name",
  picture: "Their picture",
  behavior: "How they treat people",
};

const reasonsOf = ({ reports }: Item) => [
  ...new Set(reports.map(({ reason }) => reason)),
];

export function title(item: Item) {
  if (!item.person) return KIND[item.kind];
  const name = nameOf(item);
  switch (item.kind) {
    case "help":
      return `${name} was offered help`;
    case "refused":
      return `Refused comment by ${name}`;
    case "reported_comment":
      return `Reported comment by ${name}`;
    case "reported_person": {
      const about = reasonsOf(item);
      return about.length === 1 && about[0] !== "behavior"
        ? `${name}’s ${about[0]} was reported`
        : `${name} was reported`;
    }
  }
}

type Told = Pick<Row, "kind" | "rule" | "reasons">;

export function because({ kind, rule, reasons }: Told) {
  if (kind === "help") return "May be in danger";
  if (kind === "refused") return sentence(RULE[rule ?? "other"]);
  return sentence(
    reasons
      .map((reason) =>
        reason === "worried" ? "Someone is worried about them" : REASON[reason],
      )
      .map((reason, i) => (i ? reason.toLowerCase() : reason))
      .join(", "),
  );
}

export const becauseOf = (item: Item) =>
  item.rule
    ? sentence(RULE[item.rule])
    : because({ ...item, reasons: reasonsOf(item) });

const SAID = 140;

export const opening = (words: string) =>
  words.length > SAID
    ? `${words.slice(0, Math.max(words.lastIndexOf(" ", SAID), 0) || SAID)}…`
    : words;

export const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);

export const worried = (item: Item) =>
  item.asks_wrote && item.kind !== "help" && item.person !== null;

const STOPPING: DecisionName[] = ["keep_refused", "remove", "hide"];

export const canStopWith = (item: Item, { decision }: Choice) =>
  item.can_stop && STOPPING.includes(decision);

const isKept = ({ rule }: Item) => rule === "minors";

function whoSees(item: Item) {
  const name = nameOf(item);
  if (item.comment_gone_at)
    return `${name} deleted the comment ${when(item.comment_gone_at)}, so nobody sees it.`;
  if (item.seen_by_others) return "The others still see it.";
  if (item.writer_left) return `${name} is no longer in that conversation.`;
  return item.hidden_by_check
    ? "It was checked again after the report, and hidden from everyone else."
    : null;
}

function whyRefused(item: Item) {
  const name = nameOf(item);
  const refused = `Refused by the check: ${RULE[item.rule ?? "other"]}.`;
  const lines = [
    item.decisions.length ? refused : `${refused} Nobody else saw it.`,
  ];
  if (item.erased_at) return lines;
  if (item.comment_gone_at)
    lines.push(
      `${name} deleted the comment ${when(item.comment_gone_at)}, so it can’t be published.`,
    );
  else if (item.writer_left)
    lines.push(
      `${name} is no longer in that conversation, so it can’t be published.`,
    );
  if (item.published_since)
    lines.push(
      `${name} wrote another comment in the same conversation ${when(item.published_since)}, and it was published.`,
    );
  return lines;
}

export function why(item: Item): string[] {
  const name = nameOf(item);
  const decided = item.decisions.length > 0;
  switch (item.kind) {
    case "help":
      return [
        `The check found that ${name} may be in danger. Nobody else saw the comment, and it can’t be published.`,
      ];
    case "refused":
      return whyRefused(item);
    case "reported_comment": {
      const found =
        worried(item) && !reasonsOf(item).includes("worried")
          ? `The check found that ${name} may be in danger.`
          : null;
      return [found, decided ? null : whoSees(item)].filter(
        (line): line is string => line !== null,
      );
    }
    case "reported_person":
      return decided
        ? []
        : [`Nothing has changed for anyone. ${name} was not told.`];
  }
}

export function whatIsKept(item: Item) {
  const [last] = item.decisions;
  if (item.erased_at)
    return `The words were erased on ${dayOf(item.erased_at)}, ${KEPT_DAYS} days after the last decision. This item can’t be decided again.`;
  if (isKept(item))
    return "This item is kept, whatever is decided, until it is recorded as dealt with.";
  return last && item.kind !== "reported_person"
    ? `The words are erased on ${erasedOn(last.at)}.`
    : null;
}

export const reasons = (item: Item) =>
  reasonsOf(item).map((reason) => ({
    reason: REASON[reason],
    reports: item.reports.filter((report) => report.reason === reason),
  }));

const DID: Record<Exclude<DecisionName, "answered">, string> = {
  keep_refused: "Kept refused",
  publish: "Published",
  remove: "Removed",
  keep: "Kept",
  hide: "Name and picture hidden",
  no_action: "No action",
};

export const did = ({
  decision,
  stopped,
  wrote,
}: Pick<Decided, "decision" | "stopped" | "wrote">) => {
  if (decision === "answered")
    return wrote ? "Answered, someone wrote" : "Closed, nobody wrote";
  if (stopped) return `${DID[decision]}, and stopped from commenting`;
  if (wrote === null) return DID[decision];
  return `${DID[decision]}, ${wrote ? "someone wrote" : "nobody wrote"}`;
};

const LIFTED = {
  allowed: "Allowed to comment again",
  shown: "Name and picture shown again",
};

const ABOUT_A_COMMENT: DecisionName[] = [
  "keep_refused",
  "publish",
  "remove",
  "keep",
];

export function didEarlier(earlier: Item["earlier"][number]) {
  const { what, wrote = null, stopped = false, by, at, this_comment } = earlier;
  const madeBy = `${when(at)}, by ${staff(by)}`;
  if (what === "allowed" || what === "shown")
    return `${LIFTED[what]}, ${madeBy}`;
  const done = did({ decision: what, stopped, wrote });
  return ABOUT_A_COMMENT.includes(what) && !this_comment
    ? `Comment ${done.toLowerCase()}, ${madeBy}`
    : `${done}, ${madeBy}`;
}

export const decidedBy = ({ at, by }: Decided) =>
  `${sentence(when(at))}, by ${staff(by)}`;

export const byFirstName = (by: string | null) =>
  by ? first(by) : staff(null);

interface Spoken {
  name: string;
  comment: string;
  item: string;
  wrote: boolean | null;
}

const PAST: Record<DecisionName, (spoken: Spoken) => string> = {
  keep_refused: ({ comment }) => `kept ${comment} refused`,
  publish: ({ comment }) => `published ${comment}`,
  answered: ({ name, item, wrote }) =>
    wrote ? `wrote to ${name}` : `closed ${item} without writing`,
  remove: ({ comment }) => `removed ${comment}`,
  keep: ({ comment }) => `kept ${comment}`,
  hide: ({ name }) => `hid ${name}’s name and picture`,
  no_action: ({ item }) => `closed ${item} with no action`,
};

const whoDid = (
  { by, decision, wrote }: Decided,
  spoken: Omit<Spoken, "wrote">,
) => `${sentence(byFirstName(by))} ${PAST[decision]({ ...spoken, wrote })}`;

export const lastOne = ({ name, last }: Row) =>
  last
    ? `The last decision: ${whoDid(last, {
        name: first(name),
        comment: "a comment",
        item: "an item",
      })}, ${when(last.at)}.`
    : null;

export function whatChanged(before: Item, now: Item): string {
  const name = nameOf(now);
  const [last] = now.decisions;
  if (last && last.at !== before.decisions[0]?.at)
    return `${whoDid(last, {
      name,
      comment: "this comment",
      item: "this",
    })} ${ago(last.at)}.`;
  if (now.asks_wrote && !before.asks_wrote)
    return `${name} may be in danger. Say whether someone wrote before deciding.`;
  if (now.comment_gone_at && !before.comment_gone_at)
    return `${name} deleted the comment ${ago(now.comment_gone_at)}.`;
  if (now.writer_left && !before.writer_left)
    return `${name} is no longer in that conversation.`;
  if (now.reports.length > before.reports.length)
    return "Someone else reported this.";
  if (now.person?.stopped && !before.person?.stopped)
    return `${byFirstName(now.person.stopped.by)} stopped ${name} from commenting.`;
  return "This item has changed. Read it again before deciding.";
}

export interface Choice {
  id: string;
  decision: DecisionName;
  wrote?: boolean;
  label: string;
  confirm: string;
  ask: string;
  effect: string;
  after: string;
  danger?: boolean;
}

const lastDecision = ({ decisions }: Item) => decisions[0]?.decision;

function toRefused(item: Item, name: string): Choice[] {
  return [
    {
      id: "keep_refused",
      decision: "keep_refused",
      label: "Keep Refused",
      confirm: "Keep Refused",
      ask: `Keep ${name}’s comment refused?`,
      effect: item.seen_by_others
        ? `The comment disappears for everyone but ${name}, who sees it marked as removed, with the rules and our address.`
        : `Nobody else sees ${name}’s comment. ${name} already knows it was not published.`,
      after: `${name}’s comment stays refused.`,
    },
    {
      id: "publish",
      decision: "publish",
      label: "Publish",
      confirm: "Publish",
      ask: `Publish ${name}’s comment?`,
      effect: `${name}’s comment appears in the conversation, dated now. The people it was for can see it.`,
      after: `Published. ${name}’s comment is in the conversation.`,
    },
  ];
}

function toHelp(name: string): Choice[] {
  return [
    {
      id: "wrote",
      decision: "answered",
      wrote: true,
      label: `I Wrote to ${name}`,
      confirm: `I Wrote to ${name}`,
      ask: `Did you write to ${name}?`,
      effect: `The item closes and says that you wrote to ${name}.`,
      after: `You wrote to ${name}. The item is closed.`,
    },
    {
      id: "nobody_wrote",
      decision: "answered",
      wrote: false,
      label: "Nobody Wrote",
      confirm: "Nobody Wrote",
      ask: `Close without writing to ${name}?`,
      effect: `${name} was due an email today. The item closes and says that nobody wrote.`,
      after: `Nobody wrote to ${name}. The item is closed.`,
    },
  ];
}

function removing(item: Item, name: string) {
  if (item.comment_gone_at)
    return `${name} already deleted the comment. The item closes and says that it was removed.`;
  return item.seen_by_others
    ? `The comment disappears for everyone but ${name}, who sees it marked as removed, with the rules and our address.`
    : `The comment stays hidden from everyone but ${name}, who sees it marked as removed, with the rules and our address.`;
}

function keeping(item: Item, name: string) {
  if (item.comment_gone_at)
    return `${name} already deleted the comment, so nothing changes for anyone.`;
  const blind = item.reports.filter(({ reason }) => reason !== "worried");
  const who = blind.length === 1 ? "person" : `${blind.length} people`;
  if (!item.seen_by_others)
    return blind.length
      ? `The comment comes back for everyone except the ${who} who reported it.`
      : "The comment comes back for everyone.";
  if (!blind.length)
    return "Nothing changes for anyone. The person who is worried goes on seeing the comment too.";
  return `The others go on seeing the comment. The ${who} who reported it ${blind.length === 1 ? "doesn’t" : "don’t"}.`;
}

function toReportedComment(item: Item, name: string): Choice[] {
  return [
    {
      id: "remove",
      decision: "remove",
      danger: true,
      label: "Remove",
      confirm: "Remove",
      ask: `Remove ${name}’s comment?`,
      effect: removing(item, name),
      after: item.comment_gone_at
        ? "The item is closed."
        : `${name}’s comment is removed. Only ${name} still sees it.`,
    },
    {
      id: "keep",
      decision: "keep",
      label: "Keep",
      confirm: "Keep",
      ask: `Keep ${name}’s comment?`,
      effect: keeping(item, name),
      after: item.comment_gone_at
        ? "The item is closed."
        : item.seen_by_others
          ? `${name}’s comment stays. The others still see it.`
          : `${name}’s comment is back.`,
    },
  ];
}

function toReportedPerson(item: Item, name: string): Choice[] {
  const comesBack = lastDecision(item) === "hide" && item.person?.hidden;
  return [
    {
      id: "hide",
      decision: "hide",
      danger: true,
      label: "Hide Name and Picture",
      confirm: "Hide Name and Picture",
      ask: `Hide ${name}’s name and picture?`,
      effect: `Other readers see “VerseMate reader” and no picture, also after ${name} signs in again. ${name} sees that it was hidden, with our address.`,
      after: `${name}’s name and picture are hidden.`,
    },
    {
      id: "no_action",
      decision: "no_action",
      label: "No Action",
      confirm: "No Action",
      ask: "Close with no action?",
      effect: comesBack
        ? `Other readers see ${name}’s name and picture again.`
        : `The item closes and nothing changes for anyone. ${name} is not told.`,
      after: comesBack
        ? `${name}’s name and picture are back.`
        : `Closed. Nothing changed for ${name}.`,
    },
  ];
}

const ofKind = (item: Item): Choice[] => {
  const name = nameOf(item);
  switch (item.kind) {
    case "refused":
      return toRefused(item, name);
    case "help":
      return toHelp(name);
    case "reported_comment":
      return toReportedComment(item, name);
    case "reported_person":
      return toReportedPerson(item, name);
  }
};

export const choices = (item: Item) =>
  ofKind(item).filter(({ decision }) => item.choices.includes(decision));

const NEEDS_LOOKING: DecisionName[] = ["publish", "keep", "no_action"];

export const needsLooking = (item: Item, { decision }: Choice) =>
  item.covered && NEEDS_LOOKING.includes(decision);
