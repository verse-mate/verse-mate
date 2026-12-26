import { Copy, EyeOff, Mail, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  type Decision,
  type Item,
  type Verdict,
  moved,
  say,
  useSession,
} from "./api";
import { type Asked, Confirm } from "./confirm";
import {
  KIND,
  because,
  choices,
  dayOf,
  did,
  erasedOn,
  first,
  heldUntilShown,
  people,
  reasons,
  sentence,
  shortDay,
  since,
  taken as takenBy,
  title,
  when,
  why,
  worried,
} from "./copy";
import { stay } from "./nav";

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
  const [last] = item.decisions;
  const decided = Boolean(last);
  return (
    <li>
      <button
        type="button"
        className="adm-queue-row"
        aria-current={current ? "true" : undefined}
        onClick={onOpen}
      >
        <span className="line">
          {item.urgent && !decided ? <Urgent /> : null}
          <span className="grow">{KIND[item.kind]}</span>
          <span className="wait">
            {decided ? shortDay(last.at) : since(item.opened_at)}
          </span>
        </span>
        {item.person ? <span className="who">{item.person.name}</span> : null}
        <span className="because">
          {decided ? `${did(last)}, by ${first(last.by)}` : because(item)}
          {item.erased_at ? ". Words erased" : ""}
        </span>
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
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (all) list.current?.querySelector("li")?.focus();
  }, [all]);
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
      <ol ref={list} aria-label="The comments before it">
        {comments.slice(folded).map(({ name, body }) => (
          <li key={body} tabIndex={-1}>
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
  const revealed = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (shown) revealed.current?.focus();
  }, [shown]);
  if (item.covered && !shown) return <Covered item={item} onShow={onShow} />;
  if (item.covered)
    return (
      <p ref={revealed} tabIndex={-1} className="adm-label">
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

function Reasons({ item }: { item: Item }) {
  const name = first(item.person?.name);
  const reason = why(item);
  const all = reasons(item);
  const [last] = item.decisions;
  return (
    <div className="adm-why">
      {all.length > 1 ? (
        <p>{`Reported by ${people(item.reports?.length ?? 0)}`}</p>
      ) : null}
      {all.map(({ reason, by, reports }) => (
        <div key={reason}>
          <p>{all.length > 1 ? reason : `Reported by ${by}: ${reason}`}</p>
          {reports.map(({ note, at }) => (
            <p key={at} className="adm-label">
              {note ? `${sentence(when(at))}: “${note}”` : sentence(when(at))}
            </p>
          ))}
        </div>
      ))}
      {reason ? <p>{reason}</p> : null}
      {item.deleted_at ? (
        <p>{`${name} deleted the comment ${when(item.deleted_at)}, so it can’t be published.`}</p>
      ) : null}
      {item.rewritten_at ? (
        <p>{`${name} wrote another comment in the same conversation ${when(item.rewritten_at)}, and it was published.`}</p>
      ) : null}
      {item.covered && item.kind === "refused" ? (
        <p className="adm-label">
          This item is kept, whatever is decided, until it is recorded as dealt
          with.
        </p>
      ) : null}
      {item.erased_at ? (
        <p>{`The words were erased on ${dayOf(item.erased_at)}, 90 days after the last decision. This item can’t be decided again.`}</p>
      ) : null}
      {last && !item.erased_at && item.kind !== "reported_person" ? (
        <p className="adm-label">{`The words are erased on ${erasedOn(last.at)}.`}</p>
      ) : null}
    </div>
  );
}

function Write({ item }: { item: Item }) {
  const name = first(item.person?.name);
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
          href={`mailto:${item.person?.email}`}
          onClick={stay}
        >
          <Mail size={20} strokeWidth={1.75} aria-hidden />
          {`Write to ${name}`}
        </a>
        <button
          type="button"
          className="adm-button"
          onClick={() => say(`${name}’s address is copied.`)}
        >
          <Copy size={20} strokeWidth={1.75} aria-hidden />
          Copy Address
        </button>
        <button
          type="button"
          className="adm-button"
          onClick={() => say("The message is copied.")}
        >
          <Copy size={20} strokeWidth={1.75} aria-hidden />
          Copy Message
        </button>
      </div>
    </div>
  );
}

const line = (what: string, at: string, by: string) =>
  `${what}, ${when(at)}, by ${by}`;

function Facts({ item, again }: { item: Item; again?: Decision }) {
  const { person, earlier } = item;
  if (!person) return null;
  return (
    <dl className="adm-who">
      {again ? (
        <div>
          <dt>Decided before</dt>
          <dd>{line(did(again), again.at, again.by)}</dd>
        </div>
      ) : null}
      <div>
        <dt>Who</dt>
        <dd>
          {person.name}
          <span>{person.email}</span>
          {person.stopped ? (
            <span className="one">{`Can’t comment since ${dayOf(person.stopped.at)}, stopped by ${first(person.stopped.by)}`}</span>
          ) : null}
          {person.hidden ? (
            <span className="one">
              Other readers already see “VerseMate reader”
            </span>
          ) : null}
        </dd>
      </div>
      <div>
        <dt>Reader since</dt>
        <dd>{dayOf(person.since)}</dd>
      </div>
      <div>
        <dt>Earlier decisions</dt>
        <dd>
          {earlier.length === 0 ? "None" : null}
          {earlier.map(({ what, at, by }) => (
            <span key={at} className="one">
              {line(what, at, by)}
            </span>
          ))}
        </dd>
      </div>
    </dl>
  );
}

function Said() {
  const { toast } = useSession();
  return toast ? (
    <span className="adm-toast" aria-hidden>
      {toast}
    </span>
  ) : null;
}

function Decide({
  item,
  shown,
  onDecide,
  onCancel,
}: {
  item: Item;
  shown: boolean;
  onDecide: (id: Verdict) => void;
  onCancel?: () => void;
}) {
  const held = shown ? null : heldUntilShown(item);
  const what = item.kind === "reported_person" ? "picture" : "comment";
  return (
    <div className="adm-decide">
      <Said />
      {onCancel ? <Decisions item={item} /> : null}
      <div className="adm-buttons">
        {choices(item).map((choice) => (
          <button
            key={choice.id}
            type="button"
            className="adm-button"
            data-choice={choice.id}
            aria-disabled={held === choice.id || undefined}
            aria-describedby={held === choice.id ? "held" : undefined}
            onClick={() => {
              if (held !== choice.id) onDecide(choice.id);
            }}
          >
            {choice.label}
          </button>
        ))}
      </div>
      {held ? (
        <p id="held" className="adm-label">
          {`Show the ${what} before choosing ${choices(item).find(({ id }) => id === held)?.label}.`}
        </p>
      ) : null}
      {onCancel ? (
        <button type="button" className="adm-link" onClick={onCancel}>
          Leave It as It Is
        </button>
      ) : null}
    </div>
  );
}

function Decisions({ item }: { item: Item }) {
  return (
    <ol className="adm-decisions" aria-label="Decisions">
      {item.decisions.map((decision) => (
        <li key={decision.at}>
          {did(decision)}
          <span>{`${sentence(when(decision.at))}, by ${decision.by}`}</span>
        </li>
      ))}
    </ol>
  );
}

function Decided({
  item,
  taken,
  onAgain,
}: { item: Item; taken?: boolean; onAgain: () => void }) {
  return (
    <div className="adm-decide">
      <Said />
      {taken ? (
        <p>{takenBy(item, item.decisions[0])}</p>
      ) : (
        <Decisions item={item} />
      )}
      <div className="adm-buttons">
        <button type="button" className="adm-button" onClick={onAgain}>
          Decide Again
        </button>
      </div>
    </div>
  );
}

export type ItemProps = {
  item: Item;
  again?: Decision;
  taken?: boolean;
  asked?: Asked;
  steps?: Partial<Record<Verdict, () => void>>;
  onDone: (item: Item, decision: Decision) => void;
};

export function ItemView({
  item,
  again,
  taken,
  asked,
  steps,
  onDone,
}: ItemProps) {
  const [shown, setShown] = useState(false);
  const [asking, setAsking] = useState<Asked | undefined>(asked);
  const [reopened, setReopened] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (moved() && !asked) heading.current?.focus();
  }, [asked]);
  const page = useRef<HTMLElement>(null);
  const reopen = (open: boolean) => {
    flushSync(() => setReopened(open));
    page.current
      ?.querySelector<HTMLElement>(".adm-decide .adm-button")
      ?.focus();
  };
  const closed = item.decisions.length > 0 && !reopened;
  return (
    <article
      ref={page}
      className="adm-item"
      aria-labelledby={`item-${item.id}`}
    >
      <div className="scroll">
        <header>
          <p className="meta" id={`meta-${item.id}`}>
            {item.urgent && !closed ? <Urgent /> : null}
            {item.decisions.length ? null : (
              <span>{`Waiting ${since(item.opened_at)}`}</span>
            )}
            {item.kind === "reported_person" ? null : (
              <span>{`Sent ${when(item.sent_at ?? item.opened_at)}`}</span>
            )}
          </p>
          <h2
            id={`item-${item.id}`}
            aria-describedby={`meta-${item.id}`}
            ref={heading}
            tabIndex={-1}
          >
            {title(item)}
          </h2>
        </header>
        <Before item={item} />
        <Words item={item} shown={shown} onShow={() => setShown(true)} />
        <Reasons item={item} />
        {!closed && (item.kind === "help" || worried(item)) ? (
          <Write item={item} />
        ) : null}
        {item.erased_at ? <Decisions item={item} /> : null}
        <Facts item={item} again={again} />
      </div>
      {item.erased_at ? null : closed ? (
        <Decided item={item} taken={taken} onAgain={() => reopen(true)} />
      ) : (
        <Decide
          item={item}
          shown={shown}
          onCancel={reopened ? () => reopen(false) : undefined}
          onDecide={(id) => (steps?.[id] ?? (() => setAsking({ id })))()}
        />
      )}
      {asking ? (
        <Confirm
          item={item}
          asked={asking}
          onClose={() => {
            flushSync(() => setAsking(undefined));
            page.current
              ?.querySelector<HTMLElement>(`[data-choice="${asking.id}"]`)
              ?.focus();
          }}
          onDone={(decision) => {
            flushSync(() => setAsking(undefined));
            if (reopened) reopen(false);
            onDone(item, decision);
          }}
        />
      ) : null}
    </article>
  );
}
