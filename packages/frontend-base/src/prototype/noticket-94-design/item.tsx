import { ArrowLeft, Copy, EyeOff, Mail, TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Item } from "./api";
import {
  KIND,
  because,
  choices,
  dayOf,
  first,
  reasons,
  sentence,
  since,
  title,
  when,
  why,
  worried,
} from "./copy";
import { stay, to } from "./nav";

export function Urgent() {
  return (
    <span className="adm-urgent">
      <TriangleAlert size={14} strokeWidth={2} aria-hidden />
      Urgent
    </span>
  );
}

export function Row({
  item,
  current,
  onOpen,
}: { item: Item; current?: boolean; onOpen: () => void }) {
  return (
    <li>
      <button
        type="button"
        className="adm-queue-row"
        aria-current={current ? "true" : undefined}
        onClick={onOpen}
      >
        <span className="line">
          {item.urgent ? <Urgent /> : null}
          <span className="grow">{KIND[item.kind]}</span>
          <span className="wait">{since(item.opened_at)}</span>
        </span>
        <span className="who">{item.person.name}</span>
        <span className="because">{because(item)}</span>
      </button>
    </li>
  );
}

function Covered({ item, onShow }: { item: Item; onShow: () => void }) {
  const picture = item.kind === "reported_person";
  return (
    <div className="adm-covered">
      <EyeOff size={24} strokeWidth={1.75} aria-hidden />
      <p>
        {picture
          ? "The picture is covered, because someone reported it as offensive."
          : "The words are covered: sexual content involving a minor."}
      </p>
      <button type="button" className="adm-button" onClick={onShow}>
        {picture ? "Show the Picture" : "Show the Comment"}
      </button>
    </div>
  );
}

const NEAR = 2;

function Before({ item }: { item: Item }) {
  const [all, setAll] = useState(false);
  const comments = item.before ?? [];
  const folded = all ? 0 : Math.max(0, comments.length - NEAR);
  if (!comments.length) return null;
  return (
    <div className="adm-before">
      {folded > 0 ? (
        <button type="button" className="adm-link" onClick={() => setAll(true)}>
          {`Show ${folded} earlier ${folded === 1 ? "comment" : "comments"}`}
        </button>
      ) : null}
      <ol aria-label="The comments before it">
        {comments.slice(folded).map(({ name, body }) => (
          <li key={body}>
            <span className="who">{name}</span> {body}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Words({
  item,
  shown,
  onShow,
}: { item: Item; shown: boolean; onShow: () => void }) {
  if (item.covered && !shown) return <Covered item={item} onShow={onShow} />;
  if (item.covered)
    return (
      <p className="adm-label">
        {item.kind === "reported_person"
          ? "The drawing holds no picture here."
          : "The drawing holds no words here."}
      </p>
    );
  return item.body ? (
    <blockquote className="adm-quote">
      <p>{item.body}</p>
    </blockquote>
  ) : null;
}

function Notes({ item }: { item: Item }) {
  const name = first(item.person.name);
  return (
    <div className="adm-why">
      {reasons(item).map(({ reason, by, reports }) => (
        <div key={reason}>
          <p>{`Reported by ${by}: ${reason}`}</p>
          {reports.map(({ note, at }) => (
            <p key={at} className="adm-label">
              {note ? `${sentence(when(at))}: “${note}”` : sentence(when(at))}
            </p>
          ))}
        </div>
      ))}
      <p>{why(item)}</p>
      {item.covered && item.kind === "refused" ? (
        <p className="adm-label">
          This item is kept, whatever is decided, until it is recorded as dealt
          with.
        </p>
      ) : null}
      {item.deleted_at ? (
        <p className="adm-label">{`${name} deleted the comment ${when(item.deleted_at)}, so it can’t be published.`}</p>
      ) : null}
      {item.rewritten_at ? (
        <p className="adm-label">{`${name} wrote another comment in the same conversation ${when(item.rewritten_at)}, and it was published.`}</p>
      ) : null}
    </div>
  );
}

function Write({ item }: { item: Item }) {
  const name = first(item.person.name);
  return (
    <div className="adm-write">
      <p>
        {item.kind === "help"
          ? `Write to ${name} today. The comment was sent ${since(item.opened_at)} ago.`
          : `If ${name} may be in danger, write today.`}
      </p>
      <div className="adm-buttons">
        <a
          className="adm-button main"
          href={`mailto:${item.person.email}`}
          onClick={stay}
        >
          <Mail size={20} strokeWidth={1.75} aria-hidden />
          {`Write to ${name}`}
        </a>
        <button type="button" className="adm-button">
          <Copy size={20} strokeWidth={1.75} aria-hidden />
          Copy Address
        </button>
        <button type="button" className="adm-button">
          <Copy size={20} strokeWidth={1.75} aria-hidden />
          Copy Text
        </button>
      </div>
    </div>
  );
}

function Who({ item }: { item: Item }) {
  const { person, earlier } = item;
  return (
    <dl className="adm-who">
      <div>
        <dt>Who</dt>
        <dd>
          {person.name}
          <span>{person.email}</span>
        </dd>
      </div>
      <div>
        <dt>Reading here since</dt>
        <dd>{dayOf(person.since)}</dd>
      </div>
      <div>
        <dt>Earlier decisions</dt>
        <dd>
          {earlier.length === 0 ? "None" : null}
          {earlier.map(({ what, at, by }) => (
            <span
              key={at}
              className="one"
            >{`${what}, ${dayOf(at)}, by ${by}`}</span>
          ))}
        </dd>
      </div>
    </dl>
  );
}

export function Decide({
  item,
  shown,
  onDecide,
}: { item: Item; shown: boolean; onDecide?: (id: string) => void }) {
  const held = item.covered && item.kind === "refused" && !shown;
  return (
    <div className="adm-decide">
      <div className="adm-buttons">
        {choices(item).map((choice) => (
          <button
            key={choice.id}
            type="button"
            className="adm-button"
            disabled={held && choice.id === "publish"}
            onClick={() => onDecide?.(choice.id)}
          >
            {choice.label}
          </button>
        ))}
      </div>
      {held ? (
        <p className="adm-label">Show the comment before publishing it.</p>
      ) : null}
    </div>
  );
}

export function ItemView({
  item,
  onDecide,
  foot,
}: { item: Item; onDecide?: (id: string) => void; foot?: ReactNode }) {
  const [shown, setShown] = useState(false);
  return (
    <article className="adm-item" aria-labelledby={`item-${item.id}`}>
      <div className="scroll">
        <header>
          <p className="meta">
            {item.urgent ? <Urgent /> : null}
            <span>{`Waiting ${since(item.opened_at)}`}</span>
            {item.kind === "reported_person" ? null : (
              <span>{`Sent ${when(item.sent_at ?? item.opened_at)}`}</span>
            )}
          </p>
          <h2 id={`item-${item.id}`} tabIndex={-1}>
            {title(item)}
          </h2>
        </header>
        <Before item={item} />
        <Words item={item} shown={shown} onShow={() => setShown(true)} />
        <Notes item={item} />
        {item.kind === "help" || worried(item) ? <Write item={item} /> : null}
        <Who item={item} />
      </div>
      {foot ?? <Decide item={item} shown={shown} onDecide={onDecide} />}
    </article>
  );
}

export function Back({ label, state }: { label: string; state: string }) {
  return (
    <a className="adm-icon" href={to(state)} aria-label={label}>
      <ArrowLeft size={24} strokeWidth={1.75} aria-hidden />
    </a>
  );
}

export function Tabs({
  current,
  waiting,
}: { current: "Waiting" | "Decided" | "Restricted People"; waiting: number }) {
  const tabs: [typeof current, string, number?][] = [
    ["Waiting", "moderation/queue", waiting],
    ["Decided", "moderation/decided"],
    ["Restricted People", "people/restricted"],
  ];
  return (
    <nav className="adm-tabs" aria-label="Moderation">
      {tabs.map(([name, state, n]) => (
        <a
          key={name}
          href={to(state)}
          aria-current={name === current ? "page" : undefined}
        >
          {name}
          {n ? <span className="number">{n}</span> : null}
        </a>
      ))}
    </nav>
  );
}

export const Page = ({ children }: { children: ReactNode }) => (
  <div className="adm">{children}</div>
);
